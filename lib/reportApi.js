/* Shared report-data logic, used by BOTH the local Express server (server.js)
 * and the Netlify serverless functions (netlify/functions/*.js). Nothing
 * here is web-framework-specific — every exported function just returns a
 * plain { status, body } pair that either caller can adapt to its own
 * response format.
 *
 * The Google Sheet is only ever read HERE. Callers never see the sheet ID,
 * the sheet URL, or any student's data beyond the single record (or top-N
 * leaderboard slice) they explicitly asked for.
 */
const path = require('path');
const ReportSource = require('../datasource.js');
const sectionSheets = require('./sectionSheets.js');

const EXAMS = ["CU 1", "TE 1", "CU 2 - I Full", "CU 2 - II Full", "CU 2 - III Full", "CU 2 - IV Full", "TE 2"];

const cachedDataByGrade = {};
const lastFetchByGrade = {};
const dataSourceByGrade = {};
const inFlightDataByGrade = {};
const cacheGenerationByGrade = {};
const CACHE_TTL = 5 * 1000; // re-fetch Google Sheet at most once every 5 seconds
const IS_PRODUCTION = process.env.NODE_ENV === 'production' || process.env.VERCEL === '1';

function normalizeGrade(grade) {
  const str = String(grade || "").trim();
  if (str === "10" || str === "X") return "10";
  if (str === "11" || str === "XI") return "11";
  return "12";
}

// Exported so server can expose a force-refresh endpoint
function bustCache(grade) {
  if (grade) {
    const g = normalizeGrade(grade);
    cacheGenerationByGrade[g] = (cacheGenerationByGrade[g] || 0) + 1;
    delete cachedDataByGrade[g];
    delete lastFetchByGrade[g];
    delete dataSourceByGrade[g];
    delete inFlightDataByGrade[g];
  } else {
    // bust all grades
    const grades = new Set([
      ...Object.keys(cachedDataByGrade),
      ...Object.keys(inFlightDataByGrade),
      ...Object.keys(cacheGenerationByGrade)
    ]);
    grades.forEach(k => {
      cacheGenerationByGrade[k] = (cacheGenerationByGrade[k] || 0) + 1;
      delete cachedDataByGrade[k];
      delete lastFetchByGrade[k];
      delete dataSourceByGrade[k];
      delete inFlightDataByGrade[k];
    });
  }
}

function mergeLocalData(liveData, g) {
  if (g !== "12") return;
  try {
    const fs = require('fs');
    const dataCode = fs.readFileSync(path.join(__dirname, '..', 'data.js'), 'utf8');
    const sandbox = { window: {} };
    require('vm').runInNewContext(dataCode, sandbox);
    const local = sandbox.window.REPORT_DATA;
    if (!local || !local.modes) return;

    if (!liveData.modes) liveData.modes = {};
    Object.keys(local.modes).forEach(modeKey => {
      const locMode = local.modes[modeKey];
      if (!liveData.modes[modeKey]) {
        liveData.modes[modeKey] = locMode;
        return;
      }
      const liveMode = liveData.modes[modeKey];
      if (locMode && locMode.students) {
        if (!liveMode.students) liveMode.students = {};
        Object.keys(locMode.students).forEach(roll => {
          if (!liveMode.students[roll]) {
            liveMode.students[roll] = locMode.students[roll];
          }
        });
        liveMode.classSize = Object.keys(liveMode.students).length;
      }
    });

    if (local.rollIndex && liveData.rollIndex) {
      Object.keys(local.rollIndex).forEach(roll => {
        if (!liveData.rollIndex[roll]) {
          liveData.rollIndex[roll] = local.rollIndex[roll];
        }
      });
    }

    if (local.mentorLinks && liveData.mentorLinks) {
      Object.keys(local.mentorLinks).forEach(roll => {
        if (!liveData.mentorLinks[roll]) {
          liveData.mentorLinks[roll] = local.mentorLinks[roll];
        }
      });
    }
  } catch (e) {
    console.error("Failed to merge local data:", e);
  }
}

async function sectionTopperRows(data, pe, exam, fresh) {
  const streamNames = {
    "Bio-Math": "Bio - Maths", "Math-CS": "Maths - CS",
    "Bio-CS": "Bio - CS", "Applied-Math": "Applied Math"
  };
  const domainOf = (value) => streamNames[value] || value;
  const keys = ["M1", "M2", "S"];
  const sections = await Promise.all(keys.map((key) =>
    sectionSheets.buildSectionPdfData(key, exam, data, { fresh })
  ));
  const maxima = new Set(sections.map((section) =>
    Number(section.totalMax) + (section.hasPed ? 100 : 0)
  ));
  if (maxima.size !== 1 || !Number.isFinite(maxima.values().next().value)) {
    throw new Error("Section workbooks disagree on the maximum marks for " + exam);
  }

  const domainSizes = {};
  Object.values(pe.students).forEach((student) => {
    const domain = domainOf(student.domainName || (student.stream || []).join("-"));
    domainSizes[domain] = (domainSizes[domain] || 0) + 1;
  });

  const byRoll = new Map();
  sections.forEach((section) => {
    const totalMax = Number(section.totalMax) + (section.hasPed ? 100 : 0);
    section.students.forEach((row) => {
      const total = Number(row.total);
      if (!Number.isFinite(total) || total <= 0) return;
      const rollNo = String(row.rollNo || "-").trim();
      const domainName = domainOf(row.stream || "Unknown stream");
      const key = rollNo !== "-" ? rollNo.toUpperCase() : section.sectionKey + ":" + row.name;
      if (byRoll.has(key)) return;
      byRoll.set(key, {
        name: row.name, rollNo, domainName,
        exams: { [exam]: { total, totalMax } }
      });
    });
  });
  // Harmony does not have a separate section workbook. Keep any entered
  // Harmony marks from the consolidated sheet in the school-wide ranking.
  Object.values(pe.students).forEach((student) => {
    if (!/^26H/i.test(String(student.rollNo || ""))) return;
    const total = Number(student.exams[exam] && student.exams[exam].total);
    if (!Number.isFinite(total) || total <= 0) return;
    const rollNo = String(student.rollNo).trim();
    byRoll.set(rollNo.toUpperCase(), {
      name: student.name, rollNo,
      domainName: domainOf(student.domainName || (student.stream || []).join("-")),
      exams: { [exam]: { total, totalMax: 600 } }
    });
  });

  const all = Array.from(byRoll.values());
  const score = (student) => student.exams[exam].total / student.exams[exam].totalMax;
  all.sort((a, b) => score(b) - score(a) || a.name.localeCompare(b.name));
  let previousScore = null, rank = 0;
  all.forEach((student, index) => {
    const currentScore = score(student);
    if (previousScore === null || Math.abs(currentScore - previousScore) > 1e-9) rank = index + 1;
    student.exams[exam].rank = rank;
    previousScore = currentScore;
  });

  const byDomain = {};
  all.forEach((student) => {
    const domain = student.domainName;
    if (!byDomain[domain]) byDomain[domain] = [];
    byDomain[domain].push(student);
  });
  Object.keys(byDomain).forEach((domain) => {
    let previousScore = null, rank = 0;
    byDomain[domain].forEach((student, index) => {
      const currentScore = score(student);
      if (previousScore === null || Math.abs(currentScore - previousScore) > 1e-9) rank = index + 1;
      student.exams[exam].domainRank = rank;
      student.exams[exam].domainSize = Math.max(domainSizes[domain] || 0, byDomain[domain].length);
      previousScore = currentScore;
    });
  });

  return { all, totalMax: maxima.values().next().value };
}

function failedSubjects(markObj, subjects, subjectFull, threshold) {
  const failed = [];
  subjects.forEach((code) => {
    const raw = markObj[code];
    const value = String(raw == null ? "" : raw).trim();
    if (!value || /^(AB|A|ABSENT|-)$/i.test(value)) return;
    const mark = Number(value);
    if (!Number.isFinite(mark) || mark < 0 || mark > 100) return;
    if (mark < threshold) {
      failed.push({ code, name: (subjectFull && subjectFull[code]) || code, mark });
    }
  });
  return failed;
}

async function getData(grade, forceFresh) {
  const g = normalizeGrade(grade);

  if (!forceFresh && cachedDataByGrade[g] && (Date.now() - (lastFetchByGrade[g] || 0) < CACHE_TTL)) {
    return cachedDataByGrade[g];
  }

  const generation = cacheGenerationByGrade[g] || 0;
  const current = inFlightDataByGrade[g];
  if (current && current.generation === generation) return current.promise;

  const promise = (async () => {
    console.log(`Fetching live data from Google Sheets for Grade ${g}...`);
    try {
      const result = await ReportSource.loadReportData(g);
      if (!result || !result.data) throw new Error("Google Sheets returned no report data.");
      if (result.live === false) {
        throw new Error(result.error || "Google Sheets live data is unavailable.");
      }

      mergeLocalData(result.data, g);
      if ((cacheGenerationByGrade[g] || 0) === generation) {
        cachedDataByGrade[g] = result.data;
        lastFetchByGrade[g] = Date.now();
        dataSourceByGrade[g] = "live";
      }
      return result.data;
    } catch (err) {
      console.error(`Failed to fetch Grade ${g} from Google Sheets:`, err);
      if (IS_PRODUCTION) throw err;

      // Keep the last known data separate from the bundled snapshot. A snapshot
      // must never replace good live data or be reported as a live source.
      if (cachedDataByGrade[g] && dataSourceByGrade[g] === "live") {
        dataSourceByGrade[g] = "stale";
        throw err;
      }

      try {
        console.log("Falling back to local data.js (offline snapshot)...");
        const fs = require('fs');
        const dataCode = fs.readFileSync(path.join(__dirname, '..', 'data.js'), 'utf8');
        const sandbox = { window: {} };
        require('vm').runInNewContext(dataCode, sandbox);
        if (sandbox.window.REPORT_DATA) {
          const snapshot = sandbox.window.REPORT_DATA;
          if ((cacheGenerationByGrade[g] || 0) === generation) {
            cachedDataByGrade[g] = snapshot;
            lastFetchByGrade[g] = Date.now();
            dataSourceByGrade[g] = "snapshot";
          }
          return snapshot;
        }
      } catch (fallbackErr) {
        console.error("Local fallback failed:", fallbackErr);
      }
      throw err;
    }
  })();

  const entry = { generation, promise };
  inFlightDataByGrade[g] = entry;
  try {
    return await promise;
  } finally {
    if (inFlightDataByGrade[g] === entry) delete inFlightDataByGrade[g];
  }
}

function conductedExams(m) { return m.exams.filter((ex) => m.conducted[ex]); }
function latestConductedExam(m) {
  const c = conductedExams(m);
  return c.length ? c[c.length - 1] : m.exams[0];
}
function findByRollCI(students, roll) {
  if (students[roll]) return students[roll];
  for (const k in students) if (k.toUpperCase() === roll) return students[k];
  return null;
}
// only the fields the frontend actually needs to render/print a report —
// never the `students` map for anyone else in that mode
function stripMode(m) {
  return {
    type: m.type, label: m.label, exams: m.exams, conducted: m.conducted,
    classSize: m.classSize, topper: m.topper, classStats: m.classStats,
    subjects: m.subjects, subjectFull: m.subjectFull
  };
}
function envelope(data, grade) {
  const source = dataSourceByGrade[normalizeGrade(grade)] || "unknown";
  const meta = source === "live" ? data.meta : Object.assign({}, data.meta, { source: "Offline snapshot" });
  return {
    live: source === "live",
    source,
    when: lastFetchByGrade,
    meta,
    peClassSize: data.modes["PE - Analysis"].classSize
  };
}

async function getMeta(grade, forceFresh) {
  try {
    const data = await getData(grade, forceFresh);
    return { status: 200, body: envelope(data, grade) };
  } catch (err) {
    return { status: 503, body: { error: 'Failed to load report data', details: err.message } };
  }
}

async function getLookup(mode, rollRaw, grade, forceFresh) {
  const roll = (rollRaw || '').toUpperCase().trim();
  if (!roll || !mode) return { status: 400, body: { error: 'roll and mode are required' } };
  try {
    let g = "12";
    const str = String(grade || "").trim();
    if (str === "10" || str === "X") g = "10";
    else if (str === "11" || str === "XI") g = "11";
    let effectiveMode = mode;
    if (effectiveMode === "CU 2" || effectiveMode === "Cumulative II" || /^(Full\s*Po[rs]tion)$/i.test(effectiveMode)) {
      effectiveMode = "CU 2 - I Full";
    } else if (/^Full\s*Po[rs]tion\s*-\s*(.+)$/i.test(effectiveMode)) {
      const part = effectiveMode.match(/^Full\s*Po[rs]tion\s*-\s*(.+)$/i)[1];
      effectiveMode = "CU 2 - " + part;
    }
    if (/^(TE\s*2|Second\s*Half)$/i.test(effectiveMode)) {
      effectiveMode = "TE 2";
    }
    const failThreshold = (effectiveMode === "CU 1" || effectiveMode.indexOf("CU 2") === 0) ? 35 : ((g === "12") ? 45 : 30);

    const data = await getData(grade, forceFresh);
    const env = envelope(data, g);

    const mentorNode = (data.mentorLinks && data.mentorLinks[roll]) || null;
    let mentorReportUrl = null;
    if (mentorNode && mentorNode.links) {
      mentorReportUrl = mentorNode.links[effectiveMode] || mentorNode.links[mode] || mentorNode.links["CU 1"] || mentorNode.links["TE 1"] || mentorNode.links["TE 2"] || null;
    }

    if (effectiveMode === "PE - Analysis") {
      const pe = data.modes["PE - Analysis"];
      const student = findByRollCI(pe.students, roll);
      if (!student) return { status: 200, body: Object.assign({}, env, { found: false, reason: "not-found" }) };
      return { status: 200, body: Object.assign({}, env, { found: true, kind: "analysis", grade: g, failThreshold, mode: stripMode(pe), student, mentorReportUrl }) };
    }

    if (effectiveMode === "Final Mark Sheet" || effectiveMode === "final" || effectiveMode === "Final" || /final\s*mark\s*sheet/i.test(effectiveMode)) {
      const idx = data.rollIndex[roll] || [];
      const stream = idx.find((m2) => m2 !== "PE - Analysis");
      if (stream) {
        const groupMode = data.modes[stream];
        const student = groupMode.students[roll];
        const pe = data.modes["PE - Analysis"];
        const peStudent = pe ? findByRollCI(pe.students, roll) : null;
        if (student) {
          return {
            status: 200,
            body: Object.assign({}, env, {
              found: true,
              kind: "final",
              grade: g,
              failThreshold,
              mode: stripMode(groupMode),
              student,
              peStudent,
              mentorReportUrl
            })
          };
        }
      }
      return { status: 200, body: Object.assign({}, env, { found: false, reason: "not-found" }) };
    }

    if (EXAMS.indexOf(effectiveMode) === -1 && effectiveMode !== "CU 2") return { status: 400, body: { error: 'Unknown mode' } };

    const idx = data.rollIndex[roll] || [];
    const stream = idx.find((m2) => m2 !== "PE - Analysis");
    if (stream) {
      const groupMode = data.modes[stream];
      const student = groupMode.students[roll];
      if (student) {
        if (!groupMode.conducted[effectiveMode] && !groupMode.conducted[mode]) {
          return {
            status: 200, body: Object.assign({}, env, {
              found: false, reason: "not-conducted", grade: g, failThreshold, availableExams: conductedExams(groupMode), mentorReportUrl
            })
          };
        }
        return {
          status: 200, body: Object.assign({}, env, {
            found: true, kind: "exam", exam: effectiveMode, grade: g, failThreshold, mode: stripMode(groupMode), student, mentorReportUrl
          })
        };
      }
    }
    return { status: 200, body: Object.assign({}, env, { found: false, reason: "not-found" }) };
  } catch (err) {
    return { status: 500, body: { error: 'Failed to load report data', details: err.message } };
  }
}

async function getLeaderboard(scope, nRaw, grade, examOrFresh, forceFresh) {
  let examMode = null;
  let fresh = false;
  if (typeof examOrFresh === 'boolean') {
    fresh = examOrFresh;
  } else if (typeof examOrFresh === 'string') {
    examMode = examOrFresh.trim();
    fresh = !!forceFresh;
  } else if (forceFresh) {
    fresh = !!forceFresh;
  }

  let g = "12";
  const str = String(grade || "").trim();
  if (str === "10" || str === "X") g = "10";
  else if (str === "11" || str === "XI") g = "11";
  let failThreshold = (g === "12") ? 45 : 30;
  const minFailsRequired = (g === "12") ? 1 : 4; // Class 12: fail in even 1 subject (>= 1); other classes: > 3 subjects

  const n = Math.max(1, Math.min(100, (nRaw && nRaw != '5') ? parseInt(nRaw, 10) : 25));
  try {
    const data = await getData(grade, fresh);
    const env = envelope(data, g);
    const pe = data.modes["PE - Analysis"];
    const validExams = (pe && pe.exams) || EXAMS;
    const conducted = pe ? conductedExams(pe) : [];
    let targetExam = examMode;
    if (targetExam) {
      if (/^(TE\s*2|Second\s*Half)$/i.test(targetExam)) {
        targetExam = "TE 2";
      } else if (targetExam === "CU 2" || targetExam === "Cumulative II" || /^(Full\s*Po[rs]tion)$/i.test(targetExam)) {
        targetExam = "CU 2 - I Full";
      } else if (/^Full\s*Po[rs]tion\s*-\s*(.+)$/i.test(targetExam)) {
        const part = targetExam.match(/^Full\s*Po[rs]tion\s*-\s*(.+)$/i)[1];
        targetExam = "CU 2 - " + part;
      }
    }
    const exam = (targetExam && validExams.includes(targetExam)) ? targetExam : latestConductedExam(pe);
    if (exam === "CU 1" || exam.indexOf("CU 2") === 0) failThreshold = 35;
    let all = Object.keys(pe.students).map((k) => pe.students[k]);
    let totalMax;
    if ((scope === "school" || scope === "stream") && g === "12" &&
        sectionSheets.supports("M1", exam, g)) {
      const sectionRanking = await sectionTopperRows(data, pe, exam, fresh);
      all = sectionRanking.all;
      totalMax = sectionRanking.totalMax;
    }

    function slim(s) {
      const e = {}; e[exam] = s.exams[exam];
      return { name: s.name, rollNo: s.rollNo, domainName: s.domainName || (s.stream || []).join("-"), exams: e };
    }

    if (scope === "school") {
      const list = all
        .filter((s) => s.exams[exam] && s.exams[exam].rank != null)
        .sort((a, b) => a.exams[exam].rank - b.exams[exam].rank)
        .slice(0, n).map(slim);
      return { status: 200, body: Object.assign({}, env, { exam, grade: g, failThreshold, totalMax, availableExams: validExams, conductedExams: conducted, classSize: pe.classSize, list }) };
    }

    if (scope === "stream") {
      const groups = {}, order = [];
      all.forEach((s) => {
        const e = s.exams[exam];
        if (!e || e.domainRank == null) return;
        const dom = s.domainName || (s.stream || []).join("-");
        if (!groups[dom]) { groups[dom] = []; order.push(dom); }
        groups[dom].push(s);
      });
      const out = order.map((dom) => {
        groups[dom].sort((a, b) => a.exams[exam].domainRank - b.exams[exam].domainRank);
        return { domain: dom, size: groups[dom].length, list: groups[dom].slice(0, n).map(slim) };
      });
      return { status: 200, body: Object.assign({}, env, { exam, grade: g, failThreshold, totalMax, availableExams: validExams, conductedExams: conducted, groups: out }) };
    }

    if (scope === "slow") {
      const slowList = [];
      const sectionBased = g === "12" && sectionSheets.supports("M1", exam, g);
      if (sectionBased) {
        const sections = await Promise.all(["M1", "M2", "S"].map((key) =>
          sectionSheets.buildSectionPdfData(key, exam, data, { fresh })
        ));
        const seen = new Set();
        sections.forEach((section) => {
          const subjects = section.hasPed ? section.subjects.concat("PED") : section.subjects;
          section.students.forEach((student) => {
            const rollNo = String(student.rollNo || "-").trim();
            const key = rollNo !== "-" ? rollNo.toUpperCase() : section.sectionKey + ":" + student.name;
            if (seen.has(key)) return;
            seen.add(key);
            const failedSubs = failedSubjects(student.marks, subjects, section.subjectFull, failThreshold);
            if (failedSubs.length < minFailsRequired) return;
            slowList.push({
              name: student.name, rollNo,
              domainName: student.stream,
              failedSubjects: failedSubs,
              failedCount: failedSubs.length,
              total: Number(student.total) || 0
            });
          });
        });
      }
      const modes = data.modes;
      Object.keys(modes).forEach((mName) => {
        if (mName === "PE - Analysis") return;
        const groupMode = modes[mName];
        if (!groupMode || !groupMode.students || !groupMode.subjects) return;
        if (groupMode.conducted && !groupMode.conducted[exam]) return;

        Object.keys(groupMode.students).forEach((roll) => {
          const st = groupMode.students[roll];
          if (sectionBased && !/^26H/i.test(String(st && st.rollNo || roll))) return;
          if (!st || !st.marks || !st.marks[exam]) return;
          const markObj = st.marks[exam];
          const failedSubs = failedSubjects(markObj, groupMode.subjects, groupMode.subjectFull, failThreshold);

          if (failedSubs.length >= minFailsRequired) {
            slowList.push({
              name: st.name,
              rollNo: st.rollNo,
              domainName: groupMode.label || mName,
              failedSubjects: failedSubs,
              failedCount: failedSubs.length,
              total: markObj.Total != null ? markObj.Total : 0
            });
          }
        });
      });

      slowList.sort((a, b) => {
        if (b.failedCount !== a.failedCount) return b.failedCount - a.failedCount;
        return a.total - b.total;
      });

      return {
        status: 200,
        body: Object.assign({}, env, {
          exam,
          grade: g,
          failThreshold,
          minFailsRequired,
          availableExams: validExams,
          conductedExams: conducted,
          classSize: pe ? pe.classSize : slowList.length,
          list: slowList
        })
      };
    }

    if (scope === "section" || scope === "series") {
      const sectionKey = String(nRaw || "").trim().toUpperCase();
      const isG10 = (g === "10");
      const SECTION_NAMES = isG10 ? {
        "H": "Harmony",
        "M": "Melody",
        "M1": "Melody",
        "M2": "Melody",
        "S": "Symphony"
      } : {
        "H": "Harmony",
        "M1": "Melody 1",
        "M2": "Melody 2",
        "S": "Symphony"
      };
      const sectionName = SECTION_NAMES[sectionKey] || sectionKey;

      // Grade 12 Full Portion II/III/IV marks are maintained in the
      // per-section workbooks.  Prefer those workbooks over the consolidated
      // tab so the on-screen sheet and the downloaded PDF match the marks the
      // teachers actually entered.
      if (sectionSheets.supports(sectionKey, exam, g)) {
        try {
          const sectionBody = await sectionSheets.buildSectionPdfData(sectionKey, exam, data, { fresh });
          return {
            status: 200,
            body: Object.assign({}, env, sectionBody, {
              availableExams: validExams,
              conductedExams: conducted
            })
          };
        } catch (sectionErr) {
          console.error('section workbook read failed, using consolidated sheet:', sectionErr);
        }
      }

      function matchesSec(rollNo, key) {
        const r = String(rollNo || "").toUpperCase();
        if (key === "H") return r.includes("H");
        if (key === "M1") return isG10 ? r.includes("M") : (r.includes("M1") || (r.includes("M") && !r.includes("M2")));
        if (key === "M2") return isG10 ? r.includes("M") : r.includes("M2");
        if (key === "M") return r.includes("M");
        if (key === "S") return r.includes("S");
        return true;
      }

      const students = [];
      const modes = data.modes;
      const subjectFull = {};

      let subjectsOrder;
      if (isG10) {
        const g10ModeKey = (sectionKey === "H") ? "X Harmony" : ((sectionKey === "S") ? "X Symphony" : "X Melody");
        const targetMode = modes[g10ModeKey] || modes["10 H"] || modes["10 M"] || modes["10 S"];
        subjectsOrder = (targetMode && targetMode.subjects) ? targetMode.subjects.slice() : ["ENG", "TAM", "MAT", "SCI", "SOC", "AI"];
      } else {
        subjectsOrder = (sectionKey === "S")
          ? ["Acc", "Bs", "Eco", "A.Math", "CS", "ENG"]
          : (sectionKey === "M2"
            ? ["PHY", "CHE", "MAT", "CS", "ENG"]
            : ["PHY", "CHE", "MAT", "BIO", "CS", "ENG"]);
        if (g === "11") subjectsOrder.push("TAM");
      }

      Object.keys(modes).forEach((mName) => {
        if (mName === "PE - Analysis") return;
        const groupMode = modes[mName];
        if (!groupMode || !groupMode.students) return;

        if (groupMode.subjectFull) {
          Object.assign(subjectFull, groupMode.subjectFull);
        }

        Object.keys(groupMode.students).forEach((roll) => {
          if (!matchesSec(roll, sectionKey)) return;
          const st = groupMode.students[roll];
          const markObj = (st.marks && st.marks[exam]) ? st.marks[exam] : {};

          // The source Total500 cell sometimes includes PED (notably in TE 2).
          // Use the academic marks printed in this row for the academic total.
          let academicSum = 0;
          let academicCount = 0;
          subjectsOrder.forEach(sub => {
            const raw = markObj[sub];
            if (raw == null || String(raw).trim() === "") return;
            const value = Number(raw);
            if (Number.isFinite(value)) { academicSum += value; academicCount++; }
          });
          const tot500 = academicCount > 0
            ? Math.round(academicSum * 100) / 100
            : (markObj.Total500 != null ? markObj.Total500 : (markObj.Total != null ? markObj.Total : 0));

          let grandTot = markObj.Total != null ? markObj.Total : tot500;
          if (st.overall && st.overall[exam] && st.overall[exam].total > 0) {
            grandTot = st.overall[exam].total;
          }
          const baseTotal = Number(tot500);
          const rawPe = markObj.PED;
          const peMark = rawPe == null || String(rawPe).trim() === "" ? NaN : Number(rawPe);
          if (Number.isFinite(baseTotal) && Number.isFinite(peMark) && peMark >= 0 && peMark <= 100) {
            grandTot = Math.round((baseTotal + peMark) * 100) / 100;
          }

          students.push({
            sNo: st.sNo,
            rollNo: st.rollNo,
            name: st.name,
            stream: groupMode.label || mName,
            marks: markObj,
            total500: tot500,
            ped: markObj.PED != null ? markObj.PED : "-",
            total: grandTot
          });
        });
      });

      // Sort students naturally by roll number
      students.sort((a, b) => (a.rollNo || "").localeCompare(b.rollNo || ""));

      // Compute summary stats for subjects and PED.
      // Grades 11 and 12 (science and commerce streams) both take Physical Education; Grade 10 does not.
      const hasPed = (g === "12" || g === "11");
      const cutoff = (exam === "CU 1" || (exam && exam.indexOf("CU 2") === 0)) ? 35 : ((g === "12") ? 45 : 30);
      const statCols = hasPed ? subjectsOrder.concat(["PED"]) : subjectsOrder.slice();
      const stats = {
        present: {},
        absent: {},
        failure: {},
        average: {},
        max: {},
        min: {}
      };

      statCols.forEach((col) => {
        let p = 0, a = 0, f = 0, sum = 0, mx = -Infinity, mn = Infinity;
        students.forEach((st) => {
          if (!st.marks || !(col in st.marks)) return;
          const raw = st.marks[col];
          const str = String(raw == null ? "" : raw).trim().toUpperCase();
          const num = parseFloat(raw);
          if (str === "AB" || str === "A") {
            a++;
          } else if (str === "" || str === "-") {
            // Blank / not entered / not enrolled
          } else if (!isNaN(num)) {
            if (num === 0 && (st.marks.Total === 0 || st.marks.Total500 === 0)) {
              // Zero with no exam total
            } else {
              p++;
              sum += num;
              if (num < cutoff) f++;
              if (num > mx) mx = num;
              if (num < mn) mn = num;
            }
          }
        });

        stats.present[col] = p;
        stats.absent[col] = a;
        stats.failure[col] = f;
        stats.average[col] = p > 0 ? (sum / p).toFixed(2) : "-";
        stats.max[col] = p > 0 ? (mx === -Infinity ? "-" : mx) : "-";
        stats.min[col] = p > 0 ? (mn === Infinity ? "-" : mn) : "-";
      });

      return {
        status: 200,
        body: Object.assign({}, env, {
          sectionKey,
          sectionName,
          exam,
          grade: g,
          hasPed,
          totalMax: g === "12" ? 500 : 600,
          failThreshold,
          availableExams: validExams,
          conductedExams: conducted,
          subjects: subjectsOrder,
          subjectFull,
          students,
          stats
        })
      };
    }

    return { status: 400, body: { error: 'scope must be "school", "stream", "slow", or "section"' } };
  } catch (err) {
    return { status: 500, body: { error: 'Failed to load report data', details: err.message } };
  }
}

module.exports = { getMeta, getLookup, getLeaderboard, getData, bustCache };


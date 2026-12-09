/*
 * Grade 12 section-level Google Sheets.
 *
 * The main consolidated workbook is not always in sync with the per-section
 * Full Portion workbooks that the teachers actually fill in.  For the section
 * mark-sheet PDF we read those section workbooks directly so the PDF shows the
 * same marks, totals, ranks and absent markers as the teacher's sheet.
 *
 * The workbooks are downloaded with the public /export?format=xlsx endpoint
 * (the gviz CSV endpoint only returns the first table of a tab, and Symphony
 * stores FPE II and FPE III in two tables on one tab).  Values are read with
 * XLSX "raw:false", i.e. the same rounded/formatted values a teacher sees in
 * Google Sheets.
 */
const XLSX = require("xlsx");

const SECTION_SHEETS = {
  M1: {
    id: "1kOD_tzGgiQuc-1E496iCJZznTOx-049VZIzMtUc78Wk",
    name: "Melody 1",
    tabs: {
      "CU 2 - II Full": "FPE2",
      "CU 2 - III Full": "FPE3",
      "CU 2 - IV Full": "FPE-4"
    }
  },
  M2: {
    id: "1EesxvwZAOWDrNNu_jGrDZaZNuBUbUhZ2jxJI6ck7wbI",
    name: "Melody 2",
    tabs: {
      "CU 2 - II Full": "FPE-2",
      "CU 2 - III Full": "FPE-3",
      "CU 2 - IV Full": "FPE-4"
    }
  },
  S: {
    id: "1IBfYvS_GX2m_JiYsOHGeX3nB6FSQiMV49ulLiQQd5Oc",
    name: "Symphony",
    tabs: {
      "CU 2 - II Full": "FPE 2 & 3",
      "CU 2 - III Full": "FPE 2 & 3",
      "CU 2 - IV Full": "FPE 4"
    }
  }
};

const SUBJECT_MAP = {
  eng: "ENG",
  english: "ENG",
  phy: "PHY",
  physics: "PHY",
  che: "CHE",
  chemistry: "CHE",
  math: "MAT",
  maths: "MAT",
  mathematics: "MAT",
  cs: "CS",
  computerscience: "CS",
  bio: "BIO",
  biology: "BIO",
  pe: "PED",
  ped: "PED",
  physicaleducation: "PED",
  acc: "Acc",
  accountancy: "Acc",
  bs: "Bs",
  businessstudies: "Bs",
  eco: "Eco",
  economics: "Eco",
  amath: "A.Math",
  appliedmath: "A.Math",
  appliedmaths: "A.Math"
};

const SUBJECT_FULL = {
  ENG: "English",
  PHY: "Physics",
  CHE: "Chemistry",
  MAT: "Mathematics",
  CS: "Computer Science",
  BIO: "Biology",
  PED: "Physical Education",
  Acc: "Accountancy",
  Bs: "Business Studies",
  Eco: "Economics",
  "A.Math": "Applied Mathematics"
};

const DOMAIN_LABELS = {
  "Bio-Math": "Bio - Maths",
  "Math-CS": "Maths - CS",
  "Bio-CS": "Bio - CS",
  "Applied Math": "Applied Maths",
  CS: "Computer Science"
};

// A couple of names are spelled differently in the section workbooks and in
// the consolidated workbook.  Keys/values are normalised (lower-case, only
// letters and digits).
const NAME_ALIASES = {
  bharinishsr: "bharanishsr",
  srinivasr: "srinivashr"
};

const FETCH_TIMEOUT = 20000;
const CACHE_TTL = 5000;
const workbookCache = new Map();
const workbookInFlight = new Map();

function normalizeExam(exam) {
  const e = String(exam || "").trim();
  if (/^Full\s*Po[rs]tion\s*-\s*(.+)$/i.test(e)) {
    return "CU 2 - " + e.match(/^Full\s*Po[rs]tion\s*-\s*(.+)$/i)[1].trim();
  }
  if (/^Full\s*Po[rs]tion$/i.test(e) || /^CU\s*2$/i.test(e) || /^Cumulative\s*II$/i.test(e)) {
    return "CU 2 - I Full";
  }
  return e;
}

function supports(sectionKey, exam, grade) {
  const g = String(grade || "12").trim();
  if (!(g === "12" || g === "XII")) return false;
  const key = String(sectionKey || "").trim().toUpperCase();
  const cfg = SECTION_SHEETS[key];
  return !!(cfg && cfg.tabs[normalizeExam(exam)]);
}

function normHeader(value) {
  return String(value == null ? "" : value).toLowerCase().replace(/[^a-z0-9]/g, "");
}

function normName(value) {
  return String(value == null ? "" : value)
    .replace(/\(.*?\)/g, " ")
    .replace(/[^a-z0-9]/gi, "")
    .toLowerCase();
}

function isSheetError(value) {
  return /^#(DIV\/0!|VALUE!|REF!|N\/A|NAME\?|NUM!|NULL!|ERROR!)/i.test(String(value == null ? "" : value).trim());
}

function cleanMark(value) {
  if (value == null) return "";
  // A pasted column can leave every student's marks in one cell separated by
  // line breaks. Use the first entry for that row so it cannot spill through
  // the PDF; the other student rows still carry their own individual values.
  const raw = String(value).trim();
  const s = /[\r\n]/.test(raw) ? raw.split(/\r?\n/).map(part => part.trim()).find(Boolean) || "" : raw;
  if (!s || s === "-" || isSheetError(s)) return "";
  if (/^(ab|a|absent)$/i.test(s)) return "AB";
  if (/[\r\n]/.test(raw) && !/^\d+(?:\.\d+)?$/.test(s)) return "";
  return s;
}

function formatNumber(n) {
  if (!isFinite(n)) return "-";
  return String(Math.round(n * 100) / 100);
}

function computeTotal(marks, subjects) {
  let sum = 0;
  let count = 0;
  subjects.forEach((sub) => {
    const n = parseFloat(marks[sub]);
    if (!isNaN(n)) {
      sum += n;
      count++;
    }
  });
  return count ? formatNumber(sum) : "0";
}

function chooseAcademicTotal(sourceValue, marks, subjects) {
  const computed = computeTotal(marks, subjects);
  const source = Number(sourceValue);
  // A half-mark difference is ordinary workbook rounding. Larger differences
  // indicate a stale total formula or a pasted mark that it failed to count.
  return sourceValue !== "" && Number.isFinite(source) && Math.abs(source - Number(computed)) <= 1
    ? sourceValue : computed;
}

async function fetchWorkbook(sectionKey) {
  const cfg = SECTION_SHEETS[sectionKey];
  const url =
    "https://docs.google.com/spreadsheets/d/" +
    cfg.id +
    "/export?format=xlsx&t=" +
    Date.now();

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), FETCH_TIMEOUT);
  try {
    const res = await fetch(url, { signal: ctrl.signal });
    if (!res.ok) throw new Error(cfg.name + " sheet HTTP " + res.status);
    const buffer = Buffer.from(await res.arrayBuffer());
    // XLSX files are ZIP archives and start with "PK".  Google returns an HTML
    // login/error page when the workbook is not shared publicly.
    if (buffer.length < 4 || buffer[0] !== 0x50 || buffer[1] !== 0x4b) {
      throw new Error(cfg.name + " sheet is not publicly downloadable");
    }
    return XLSX.read(buffer, { type: "buffer", cellDates: false });
  } finally {
    clearTimeout(timer);
  }
}

async function loadWorkbook(sectionKey, fresh) {
  const now = Date.now();
  const cached = workbookCache.get(sectionKey);
  if (!fresh && cached && now - cached.when < CACHE_TTL) return cached.workbook;
  if (workbookInFlight.has(sectionKey)) return workbookInFlight.get(sectionKey);

  const promise = fetchWorkbook(sectionKey)
    .then((workbook) => {
      workbookCache.set(sectionKey, { when: Date.now(), workbook });
      return workbook;
    })
    .finally(() => workbookInFlight.delete(sectionKey));

  workbookInFlight.set(sectionKey, promise);
  return promise;
}

function findBlocks(rows) {
  const blocks = [];
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    if (!row || row.length < 2 || normHeader(row[1]) !== "studentname") continue;

    let title = "";
    for (let j = i - 1; j >= Math.max(0, i - 6); j--) {
      const text = (rows[j] || []).map((v) => String(v == null ? "" : v)).join(" ");
      if (/Examination/i.test(text)) {
        title = text;
        break;
      }
    }
    const match = title.match(/Examination\s+(I{1,3}|IV|V)\b/i);
    blocks.push({
      headerIdx: i,
      title,
      part: match ? match[1].toUpperCase() : ""
    });
  }
  return blocks;
}

function selectBlock(blocks, exam) {
  if (!blocks.length) throw new Error("No student table found in section sheet");
  if (blocks.length === 1) return blocks[0];

  const part =
    exam === "CU 2 - II Full" ? "II" : exam === "CU 2 - III Full" ? "III" : exam === "CU 2 - IV Full" ? "IV" : "";
  const matching = blocks.find((b) => b.part === part);
  if (matching) return matching;

  const fallbackIndex = part === "II" ? 0 : part === "III" ? 1 : 2;
  return blocks[Math.min(fallbackIndex, blocks.length - 1)];
}

function mapStatsRows(rows, colMap, peCol) {
  const defaultOrder = ["max", "min", "present", "absent", "failure", "average"];
  const stats = { present: {}, absent: {}, failure: {}, average: {}, max: {}, min: {} };

  rows.slice(0, 6).forEach((row, index) => {
    let key = defaultOrder[index];
    const label = String(row[0] == null ? "" : row[0]).toLowerCase();
    if (/maximum/.test(label)) key = "max";
    else if (/minimum/.test(label)) key = "min";
    else if (/present/.test(label)) key = "present";
    else if (/absent/.test(label)) key = "absent";
    else if (/failure/.test(label)) key = "failure";
    else if (/average/.test(label)) key = "average";

    Object.keys(colMap).forEach((col) => {
      const value = String(row[col] == null ? "" : row[col]).trim();
      stats[key][colMap[col]] = value === "" || isSheetError(value) ? "-" : value;
    });
    if (peCol >= 0) {
      const value = String(row[peCol] == null ? "" : row[peCol]).trim();
      stats[key].PED = value === "" || isSheetError(value) ? "-" : value;
    }
  });

  return stats;
}

function parseBlock(rows, block, exam) {
  const header = rows[block.headerIdx] || [];
  const colMap = {};
  const subjects = [];
  let snoCol = 0;
  let nameCol = 1;
  let totalCol = -1;
  let rankCol = -1;
  let peCol = -1;
  let totalMax = null;

  for (let c = 0; c < header.length; c++) {
    const h = normHeader(header[c]);
    if (!h) continue;
    if (h === "studentname") {
      nameCol = c;
      continue;
    }
    if (h === "sno") {
      snoCol = c;
      continue;
    }
    if (h === "xmark") continue;
    if (h === "rank") {
      rankCol = c;
      continue;
    }
    if (h === "total" || h === "total500" || h === "total400") {
      totalCol = c;
      if (h === "total400") totalMax = 400;
      if (h === "total500") totalMax = 500;
      continue;
    }
    const subject = SUBJECT_MAP[h];
    if (!subject) continue;
    if (subject === "PED") peCol = c;
    else {
      colMap[c] = subject;
      subjects.push(subject);
    }
  }

  const students = [];
  let r = block.headerIdx + 1;
  for (; r < rows.length; r++) {
    const row = rows[r] || [];
    const sno = String(row[snoCol] == null ? "" : row[snoCol]).trim();
    const name = String(row[nameCol] == null ? "" : row[nameCol]).trim();
    if (!name || !/^\d+$/.test(sno)) {
      if (students.length) break;
      continue;
    }

    const marks = {};
    Object.keys(colMap).forEach((col) => {
      marks[colMap[col]] = cleanMark(row[col]);
    });
    students.push({
      sno,
      name,
      marks,
      total: totalCol >= 0 ? cleanMark(row[totalCol]) : "",
      rank: rankCol >= 0 ? cleanMark(row[rankCol]) : "",
      pe: peCol >= 0 ? cleanMark(row[peCol]) : ""
    });
  }

  // The six summary rows directly below the students are Maximum, Minimum,
  // Present, Absent, Failure and Class Average.  Use them verbatim when they
  // exist so the PDF footer matches the workbook (including rounded averages).
  const statsRows = [];
  for (; r < rows.length && statsRows.length < 6; r++) {
    const row = rows[r] || [];
    const label = String(row[0] == null ? "" : row[0]).trim();
    if (/principal/i.test(label)) break;
    const hasValue =
      Object.keys(colMap).some((col) => String(row[col] == null ? "" : row[col]).trim() !== "") ||
      (totalCol >= 0 && String(row[totalCol] == null ? "" : row[totalCol]).trim() !== "") ||
      (peCol >= 0 && String(row[peCol] == null ? "" : row[peCol]).trim() !== "");
    if (!hasValue && !label) continue;
    statsRows.push(row);
  }

  return {
    subjects,
    hasPed: peCol >= 0,
    totalMax: totalMax || (exam === "CU 2 - III Full" ? 400 : 500),
    colMap,
    peCol,
    students,
    stats: statsRows.length >= 6 ? mapStatsRows(statsRows, colMap, peCol) : null
  };
}

function matchesSection(roll, sectionKey) {
  const r = String(roll || "").toUpperCase();
  if (sectionKey === "M1") return r.includes("M1") || (r.includes("M") && !r.includes("M2"));
  if (sectionKey === "M2") return r.includes("M2");
  if (sectionKey === "S") return r.includes("S");
  return true;
}

function buildNameIndex(mainData, sectionKey) {
  const section = new Map();
  const global = new Map();

  function add(map, name, meta) {
    const key = normName(name);
    if (!key) return;
    if (!map.has(key)) map.set(key, []);
    map.get(key).push(meta);
  }

  const modes = (mainData && mainData.modes) || {};
  Object.keys(modes).forEach((modeName) => {
    if (modeName === "PE - Analysis") return;
    const mode = modes[modeName];
    if (!mode || !mode.students) return;
    Object.keys(mode.students).forEach((roll) => {
      const student = mode.students[roll];
      if (!student) return;
      const meta = {
        rollNo: student.rollNo || roll,
        name: student.name,
        stream: mode.label || modeName,
        subjects: mode.subjects || []
      };
      add(global, student.name, meta);
      if (matchesSection(roll, sectionKey)) add(section, student.name, meta);
    });
  });

  // PE - Analysis also contains students who are not present in a stream tab
  // (for example a long-absentee student).  It is the fallback for roll number
  // and stream lookup.
  const pe = modes["PE - Analysis"];
  if (pe && pe.students) {
    Object.keys(pe.students).forEach((roll) => {
      const student = pe.students[roll];
      if (!student) return;
      const domain = student.domainName || (student.stream || []).join("-");
      const meta = {
        rollNo: student.rollNo || roll,
        name: student.name,
        stream: DOMAIN_LABELS[domain] || domain,
        subjects: []
      };
      add(global, student.name, meta);
      if (matchesSection(roll, sectionKey)) add(section, student.name, meta);
    });
  }

  return { section, global };
}

function uniqueByRoll(candidates) {
  const seen = new Set();
  return candidates.filter((candidate) => {
    const roll = String(candidate.rollNo || "").toUpperCase();
    if (seen.has(roll)) return false;
    seen.add(roll);
    return true;
  });
}

function resolveStudent(name, sectionKey, marks, index) {
  const key = normName(name);
  const alias = NAME_ALIASES[key] || key;
  let candidates = (index.section.get(key) || []).concat(index.section.get(alias) || []);
  if (!candidates.length) {
    candidates = (index.global.get(key) || []).concat(index.global.get(alias) || []);
  }
  candidates = uniqueByRoll(candidates);
  if (!candidates.length) return { rollNo: "", stream: "" };
  if (candidates.length === 1) return candidates[0];

  // A name should be unique within a section.  If it is not, prefer the stream
  // whose subjects contain the marks that are actually filled in the sheet.
  const markedSubjects = Object.keys(marks).filter((sub) => marks[sub] !== "" && marks[sub] !== "AB");
  let best = candidates[0];
  let bestScore = -1;
  candidates.forEach((candidate) => {
    let score = 0;
    markedSubjects.forEach((sub) => {
      if ((candidate.subjects || []).includes(sub)) score++;
    });
    if (sectionKey === "M2" && /Maths\s*-\s*CS/i.test(candidate.stream)) score += 0.5;
    if (sectionKey === "S") {
      if (marks["A.Math"] && /Applied/i.test(candidate.stream)) score += 0.5;
      if (marks.CS && /Computer/i.test(candidate.stream)) score += 0.5;
    }
    if (score > bestScore) {
      bestScore = score;
      best = candidate;
    }
  });
  return best;
}

function hasMark(value) {
  return value != null && String(value).trim() !== "" && String(value).trim().toUpperCase() !== "AB";
}

function inferStream(sectionKey, marks) {
  if (sectionKey === "M2") return "Maths - CS";
  if (sectionKey === "S") {
    if (hasMark(marks["A.Math"])) return "Applied Maths";
    return "Computer Science";
  }
  if (sectionKey === "M1") {
    const bio = hasMark(marks.BIO);
    const cs = hasMark(marks.CS);
    if (bio && cs) return "Bio - CS";
    if (bio) return "Bio - Maths";
    if (cs) return "Maths - CS";
    return "Bio - Maths";
  }
  return "";
}

function computeStats(students, subjects, hasPed, cutoff) {
  const stats = { present: {}, absent: {}, failure: {}, average: {}, max: {}, min: {} };
  const columns = subjects.concat(hasPed ? ["PED"] : []);

  columns.forEach((column) => {
    let present = 0;
    let absent = 0;
    let failure = 0;
    let sum = 0;
    let max = -Infinity;
    let min = Infinity;

    students.forEach((student) => {
      const raw = student.marks[column];
      const text = String(raw == null ? "" : raw).trim().toUpperCase();
      if (text === "AB" || text === "A") {
        absent++;
        return;
      }
      if (text === "" || text === "-") return;
      const num = parseFloat(raw);
      if (isNaN(num)) return;
      if (num === 0 && String(student.total500) === "0") return;
      present++;
      sum += num;
      if (num < cutoff) failure++;
      if (num > max) max = num;
      if (num < min) min = num;
    });

    stats.present[column] = present;
    stats.absent[column] = absent;
    stats.failure[column] = failure;
    stats.average[column] = present ? (sum / present).toFixed(2) : "-";
    stats.max[column] = present && max !== -Infinity ? max : "-";
    stats.min[column] = present && min !== Infinity ? min : "-";
  });

  return stats;
}

async function buildSectionPdfData(sectionKeyRaw, examRaw, mainData, options) {
  const sectionKey = String(sectionKeyRaw || "").trim().toUpperCase();
  const exam = normalizeExam(examRaw);
  const cfg = SECTION_SHEETS[sectionKey];
  if (!cfg) throw new Error("Unknown section: " + sectionKey);
  const tab = cfg.tabs[exam];
  if (!tab) throw new Error("No section sheet configured for " + sectionKey + " / " + exam);

  const workbook = await loadWorkbook(sectionKey, !!(options && options.fresh));
  const sheet = workbook.Sheets[tab];
  if (!sheet) throw new Error('Tab "' + tab + '" not found in ' + cfg.name + " workbook");

  const rows = XLSX.utils.sheet_to_json(sheet, { header: 1, raw: false, defval: "" });
  const block = selectBlock(findBlocks(rows), exam);
  const parsed = parseBlock(rows, block, exam);
  if (!parsed.students.length) throw new Error("No students found in " + cfg.name + " / " + tab);

  const index = buildNameIndex(mainData, sectionKey);
  const students = parsed.students.map((row) => {
    const meta = resolveStudent(row.name, sectionKey, row.marks, index);
    const marks = Object.assign({}, row.marks);
    if (parsed.hasPed) marks.PED = row.pe;
    if (row.rank !== "") marks.Rank = row.rank;

    const total500 = chooseAcademicTotal(row.total, row.marks, parsed.subjects);
    marks.Total = total500;
    const totalNumber = parseFloat(total500);
    const peNumber = parseFloat(row.pe);
    let grandTotal = totalNumber;
    if (parsed.hasPed && !isNaN(peNumber)) {
      grandTotal = (isNaN(totalNumber) ? 0 : totalNumber) + peNumber;
    }
    if (isNaN(grandTotal)) grandTotal = 0;

    return {
      sNo: row.sno,
      rollNo: meta.rollNo || "-",
      name: row.name,
      stream: meta.stream || inferStream(sectionKey, row.marks),
      marks,
      total500,
      ped: parsed.hasPed ? row.pe || "-" : "-",
      total: formatNumber(grandTotal),
      rank: row.rank || "-"
    };
  });

  const failThreshold = 35; // CU 2 / Full Portion pass mark used by reportApi
  return {
    sectionKey,
    sectionName: cfg.name,
    exam,
    grade: "12",
    hasPed: parsed.hasPed,
    totalMax: parsed.totalMax,
    failThreshold,
    subjects: parsed.subjects,
    subjectFull: SUBJECT_FULL,
    students,
    stats: parsed.stats || computeStats(students, parsed.subjects, parsed.hasPed, failThreshold),
    workbookTab: tab
  };
}

module.exports = {
  supports,
  normalizeExam,
  buildSectionPdfData,
  _internals: {
    SECTION_SHEETS,
    findBlocks,
    selectBlock,
    parseBlock,
    buildNameIndex,
    resolveStudent,
    computeStats,
    chooseAcademicTotal,
    normName
  }
};

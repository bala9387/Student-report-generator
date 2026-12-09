// Load .env into process.env if present
try { require('fs').readFileSync('.env','utf8').split(/\r?\n/).forEach(l=>{const m=l.match(/^\s*([\w]+)\s*=\s*(.*)\s*$/);if(m&&!process.env[m[1]])process.env[m[1]]=m[2].replace(/^['"]|['"]$/g,'');}); } catch(e){}

const reportApi = require('./reportApi.js');
const { toCanonicalSubject } = require('./teacherAccounts.js');

let XLSX;
try { XLSX = require('xlsx'); } catch(e) {}

const EXAMS = ["CU 1", "TE 1", "CU 2 - I Full", "CU 2 - II Full", "CU 2 - III Full", "CU 2 - IV Full", "TE 2"];
const STREAMS = ["Bio - Maths", "Bio - CS", "Maths - CS", "Applied Math", "CS"];

const { getSheetsClient } = require('./googleSheetsClient.js');

function colIndexToLetter(idx) {
  let letter = '';
  let temp = idx + 1;
  while (temp > 0) {
    let remainder = (temp - 1) % 26;
    letter = String.fromCharCode(65 + remainder) + letter;
    temp = Math.floor((temp - remainder) / 26);
  }
  return letter;
}

const PRIMARY_SHEET_ID = "16TMqtxp-U9BU6w8Zn6anHD9mdHvD23BOyf38nZa7f50";

const GRADE_SHEETS = {
  "10": "1am96_5JYsPAzLM4XZ-J4pIiUCizvInuk0AqxO1PAyUY",
  "11": "1cDEw2sfKvxHNol-o4ZNrXZmapM75iHYzHIi71plO-7Y",
  "12": PRIMARY_SHEET_ID
};

function getSpreadsheetId(grade) {
  const g = String(grade || "12").trim();
  if (g === "10" || g === "X") return GRADE_SHEETS["10"];
  if (g === "11" || g === "XI") return GRADE_SHEETS["11"];
  return GRADE_SHEETS["12"];
}

function colLetterToIndex(letters) {
  let n = 0;
  for (const ch of String(letters).toUpperCase()) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1; // 0-indexed
}

async function ensureColumnsExist(sheets, spreadsheetId, sheetUpdates) {
  const needed = {}; // tab title -> number of columns required
  sheetUpdates.forEach(u => {
    const m = String(u.range).match(/^'(.+)'!([A-Z]+)\d+$/);
    if (!m) return;
    const cols = colLetterToIndex(m[2]) + 1;
    if (!needed[m[1]] || cols > needed[m[1]]) needed[m[1]] = cols;
  });
  if (Object.keys(needed).length === 0) return;

  try {
    const meta = await sheets.spreadsheets.get({
      spreadsheetId,
      fields: "sheets.properties(sheetId,title,gridProperties.columnCount)"
    });
    const requests = [];
    (meta.data.sheets || []).forEach(s => {
      const p = s.properties;
      const want = needed[p.title];
      const have = (p.gridProperties && p.gridProperties.columnCount) || 0;
      if (want && want > have) {
        requests.push({ appendDimension: { sheetId: p.sheetId, dimension: "COLUMNS", length: want - have } });
      }
    });
    if (requests.length > 0) {
      await sheets.spreadsheets.batchUpdate({ spreadsheetId, requestBody: { requests } });
      console.log(`Added columns to ${requests.length} tab(s) so new exam blocks fit.`);
    }
  } catch (err) {
    console.warn("Could not widen sheet tabs:", err.message);
  }
}

async function writeToBothSheets(sheets, grade, sheetUpdates) {
  if (!sheetUpdates || sheetUpdates.length === 0) {
    throw new Error("No mark cells were prepared for saving. Nothing was written to the spreadsheet.");
  }
  const primaryId = getSpreadsheetId(grade);

  // Writing past a tab's last column fails, so widen any tab that is too narrow
  // (e.g. Grade 10/11 tabs need columns up to AZ for IV Full and TE 2).
  await ensureColumnsExist(sheets, primaryId, sheetUpdates);

  try {
    const result = await sheets.spreadsheets.values.batchUpdate({
      spreadsheetId: primaryId,
      requestBody: {
        valueInputOption: "USER_ENTERED",
        data: sheetUpdates
      }
    });
    const updatedCells = Number(result && result.data && result.data.totalUpdatedCells);
    const expectedCells = sheetUpdates.reduce((count, update) => count + update.values.reduce((n, row) => n + row.length, 0), 0);
    if (!Number.isFinite(updatedCells) || updatedCells !== expectedCells) {
      throw new Error(`Google Sheets confirmed ${Number.isFinite(updatedCells) ? updatedCells : 0} of ${expectedCells} cells. Keep the pending marks and retry saving.`);
    }
    console.log(`Successfully wrote ${sheetUpdates.length} updates to Google Sheet (${primaryId}).`);
  } catch (err) {
    console.error("Failed to write to Google Sheet:", err.message);
    if (err.message.includes("protected cell") || err.message.includes("protected")) {
      throw new Error("Cell Protection Error: These cells/columns are protected in Google Sheets. Open your Google Sheet, go to 'Data' -> 'Protect sheets and ranges', and grant the configured service account access to these cells.");
    }
    throw new Error(`Google Sheets write failed: ${err.message}. Make sure your Service Account email has Editor access to the sheet.`);
  }
}

async function getTeacherData(streamName, examName, grade, forceFresh) {
  const data = await reportApi.getData(grade, forceFresh);
  const isG10 = (String(grade).trim() === "10" || String(grade).trim() === "X");
  const gradeStreams = isG10 ? ["X Harmony", "X Melody", "X Symphony"] : STREAMS;
  const stream = streamName || gradeStreams[0];
  let exam = examName || EXAMS[0];
  if (exam === "CU 2" || /^(Full\s*Po[rs]tion)$/i.test(exam)) exam = "CU 2 - I Full";
  else if (/^Full\s*Po[rs]tion\s*-\s*(.+)$/i.test(exam)) {
    const part = exam.match(/^Full\s*Po[rs]tion\s*-\s*(.+)$/i)[1];
    exam = "CU 2 - " + part;
  }
  if (/^(TE\s*2|Second\s*Half)$/i.test(exam)) exam = "TE 2";

  if (stream === "PE - Analysis" || stream === "Rankwise") {
    const peMode = data.modes["PE - Analysis"];
    const students = [];
    if (peMode && peMode.students) {
      for (const roll in peMode.students) {
        const st = peMode.students[roll];
        const examMarks = (st.marks && st.marks[exam]) ? st.marks[exam] : (st.exams && st.exams[exam] ? st.exams[exam] : {});
        const totVal = examMarks.Total != null ? examMarks.Total : (examMarks.total != null ? examMarks.total : "");
        const rankVal = examMarks.Rank != null ? examMarks.Rank : (examMarks.rank != null ? examMarks.rank : "");
        students.push({
          rollNo: st.rollNo,
          sNo: st.sNo,
          name: st.name,
          marks: {
            "Total": totVal,
            "Rank": rankVal
          },
          total: (totVal !== "" && !isNaN(totVal)) ? parseFloat(totVal) : 0
        });
      }
    }
    return {
      stream: stream,
      exam: exam,
      allStreams: STREAMS,
      allExams: EXAMS,
      subjects: ["Total", "Rank"],
      subjectFull: { "Total": "Total Score", "Rank": "Class Rank" },
      students: students
    };
  }

  if (stream === "Mentor Report") {
    const students = [];
    const peMode = data.modes["PE - Analysis"];
    if (peMode) {
      for (const roll in peMode.students) {
        const st = peMode.students[roll];
        const mentorNode = (data.mentorLinks && data.mentorLinks[roll]) ? data.mentorLinks[roll] : null;
        const link = (mentorNode && mentorNode.links && mentorNode.links[exam]) ? mentorNode.links[exam] : "";
        students.push({
          rollNo: st.rollNo,
          sNo: st.sNo,
          name: st.name,
          marks: { "Link": link },
          total: 0
        });
      }
    }
    return {
      stream: stream,
      exam: exam,
      allStreams: STREAMS,
      allExams: EXAMS,
      subjects: ["Link"],
      subjectFull: { "Link": "Google Drive URL" },
      students: students
    };
  }

  if (stream === "Business Studies") {
    const amMode = data.modes["Applied Math"] || data.modes["A.Math"];
    const csMode = data.modes["CS"];
    const subjects = ["Bs", "Acc", "Eco", "ENG", "PED"];
    const subjectFull = {
      "Bs": "Business Studies",
      "Acc": "Accountancy",
      "Eco": "Economics",
      "ENG": "English",
      "PED": "Physical Education"
    };
    const allSts = [];
    if (amMode && amMode.students) {
      for (const roll in amMode.students) {
        allSts.push({ st: amMode.students[roll], origStream: "Applied Math" });
      }
    }
    if (csMode && csMode.students) {
      for (const roll in csMode.students) {
        allSts.push({ st: csMode.students[roll], origStream: "CS" });
      }
    }
    allSts.sort((a, b) => (a.st.sNo || 0) - (b.st.sNo || 0));

    const students = [];
    allSts.forEach(({ st, origStream }) => {
      // No fallback to another exam: each Full Portion part must show only its own marks.
      const examMarks = (st.marks && st.marks[exam]) || {};
      const marksObj = {};
      subjects.forEach(s => {
        marksObj[s] = examMarks[s] != null ? examMarks[s] : "";
      });
      students.push({
        rollNo: st.rollNo,
        sNo: st.sNo,
        name: st.name,
        stream: origStream,
        marks: marksObj,
        total: examMarks.Total != null ? examMarks.Total : 0
      });
    });

    const bstStreams = (gradeStreams || []).indexOf("Business Studies") >= 0 ? gradeStreams : ["Business Studies"].concat(gradeStreams || []);
    return {
      stream: "Business Studies",
      exam: exam,
      allStreams: bstStreams,
      allExams: EXAMS,
      subjects: subjects,
      subjectFull: subjectFull,
      students: students
    };
  }

  const mode = data.modes[stream];
  if (!mode) {
    throw new Error(`Unknown stream: ${stream}`);
  }

  const subjects = mode.subjects || [];
  const students = [];

  for (const roll in mode.students) {
    const st = mode.students[roll];
    const examMarks = (st.marks && st.marks[exam]) ? st.marks[exam] : {};
    const marksObj = {};
    subjects.forEach(s => {
      marksObj[s] = examMarks[s] != null ? examMarks[s] : "";
    });

    students.push({
      rollNo: st.rollNo,
      sNo: st.sNo,
      name: st.name,
      marks: marksObj,
      total: examMarks.Total != null ? examMarks.Total : 0
    });
  }

  return {
    stream: stream,
    exam: exam,
    allStreams: gradeStreams,
    allExams: EXAMS,
    subjects: subjects,
    subjectFull: mode.subjectFull,
    students: students
  };
}

function getTabName(stream, grade) {
  if (grade === "11" || grade === "XI") {
    const map11 = {
      "Bio - Maths": "PCBM",
      "Maths - CS": "PCCM",
      "Bio - CS": "PCBC",
      "Applied Math": "A.Math"
    };
    return map11[stream] || stream;
  }
  if (grade === "10" || grade === "X") {
    const map10 = {
      "X Harmony": "10 H",
      "X Melody": "10 M",
      "X Symphony": "10 S"
    };
    return map10[stream] || stream;
  }
  return stream;
}

const PE_COLS = { "CU 1": 6, "TE 1": 8, "TE 2": 12 };

async function updateStudentMarks(streamName, examName, updates, allowedCodes, allowedStreams, grade) {
  const isStreamAllowed = (stream) => {
    if (!allowedStreams || !Array.isArray(allowedStreams)) return true;
    const target = String(stream).toLowerCase();
    if (target === "business studies" || target === "commerce") {
      return allowedStreams.some(s => {
        const sl = String(s).toLowerCase();
        return sl === "business studies" || sl === "commerce" || sl === "applied math" || sl === "cs";
      });
    }
    return allowedStreams.some(s => String(s).toLowerCase() === target);
  };

  if (!Array.isArray(updates) || updates.length === 0) {
    throw new Error("No student marks were submitted for saving.");
  }

  if (!isStreamAllowed(streamName)) {
    throw new Error(`Unauthorized: You are not assigned to edit marks for ${streamName}`);
  }

  const sheets = await getSheetsClient();
  if (!sheets) {
    throw new Error("Google Sheets API credentials (GOOGLE_SERVICE_ACCOUNT_EMAIL / GOOGLE_PRIVATE_KEY) are missing.");
  }

  // Work on a copy: a rejected write must never appear in the read cache as saved.
  const data = structuredClone(await reportApi.getData(grade));

  if (streamName === "Business Studies") {
    const amMode = data.modes["Applied Math"] || data.modes["A.Math"];
    const csMode = data.modes["CS"];
    const amUpdates = [];
    const csUpdates = [];
    let unmatched = 0;
    (updates || []).forEach(upd => {
      const roll = String(upd.rollNo).trim();
      if (amMode && (amMode.students[roll] || findStudentCI(amMode.students, roll))) {
        amUpdates.push(upd);
      } else if (csMode && (csMode.students[roll] || findStudentCI(csMode.students, roll))) {
        csUpdates.push(upd);
      } else {
        unmatched++;
      }
    });
    if (unmatched > 0) throw new Error(`Could not match ${unmatched} submitted student(s) to Business Studies records. No marks were saved.`);
    let count = 0;
    if (amUpdates.length > 0) {
      const r1 = await updateStudentMarks("Applied Math", examName, amUpdates, allowedCodes, null, grade);
      count += (r1.count || amUpdates.length);
    }
    if (csUpdates.length > 0) {
      const r2 = await updateStudentMarks("CS", examName, csUpdates, allowedCodes, null, grade);
      count += (r2.count || csUpdates.length);
    }
    return { success: true, count: count };
  }

  const mode = data.modes[streamName];
  if (!mode) throw new Error(`Unknown stream: ${streamName}`);

  const peMode = data.modes["PE - Analysis"];
  const streamTabName = getTabName(streamName, grade);
  const primaryId = getSpreadsheetId(grade);

  // Live row resolver: verify actual current row in Google Sheets for target tab
  const liveRowMap = {};
  try {
    const tabRes = await sheets.spreadsheets.values.get({
      spreadsheetId: primaryId,
      range: `'${streamTabName}'!A1:B150`
    });
    const rows = tabRes.data.values || [];
    rows.forEach((r, idx) => {
      const rNo = String(r[1] || r[0] || '').trim().toUpperCase();
      if (rNo) liveRowMap[rNo] = idx + 1; // 1-indexed sheet row
    });
  } catch (err) {
    throw new Error(`Could not verify student rows in ${streamTabName}; no marks were saved. ${err.message}`);
  }

  // Live row resolver for PE - Analysis tab
  const livePeRowMap = {};
  const isG12 = String(grade || "12").trim() === "12";
  if (peMode && isG12) {
    try {
      const peRes = await sheets.spreadsheets.values.get({
        spreadsheetId: primaryId,
        range: `'PE - Analysis'!A1:B150`
      });
      const peRows = peRes.data.values || [];
      peRows.forEach((r, idx) => {
        const rNo = String(r[1] || r[0] || '').trim().toUpperCase();
        if (rNo) livePeRowMap[rNo] = idx + 1;
      });
    } catch (e) {
      throw new Error(`Could not verify student rows in PE - Analysis; no marks were saved. ${e.message}`);
    }
  }

  let effectiveExam = examName;
  if (effectiveExam === "CU 2" || /^(Full\s*Po[rs]tion)$/i.test(effectiveExam)) effectiveExam = "CU 2 - I Full";
  else if (/^Full\s*Po[rs]tion\s*-\s*(.+)$/i.test(effectiveExam)) {
    const part = effectiveExam.match(/^Full\s*Po[rs]tion\s*-\s*(.+)$/i)[1];
    effectiveExam = "CU 2 - " + part;
  }
  if (/^(TE\s*2|Second\s*Half)$/i.test(effectiveExam)) effectiveExam = "TE 2";

  const isG10 = (String(grade).trim() === "10" || String(grade).trim() === "X");
  const isG11 = (String(grade).trim() === "11" || String(grade).trim() === "XI");
  const isCommerce = (streamTabName === "Applied Math" || streamTabName === "CS" || streamTabName === "A.Math");
  const isCu2Part = !isCommerce && (effectiveExam.indexOf("CU 2 - ") === 0);

  // Live row resolver for Full Portion Exam (FPE) tab (Grade 12 CU 2 parts)
  const liveFpeRowMap = {};
  if (isG12 && isCu2Part) {
    try {
      const fpeRes = await sheets.spreadsheets.values.get({
        spreadsheetId: primaryId,
        range: "'Full Portion Exam (FPE)'!A1:B150"
      });
      const fpeRows = fpeRes.data.values || [];
      fpeRows.forEach((r, idx) => {
        const rNo = String(r[1] || r[0] || '').trim().toUpperCase();
        if (rNo) liveFpeRowMap[rNo] = idx + 1; // 1-indexed sheet row
      });
    } catch (err) {
      throw new Error(`Could not verify student rows in Full Portion Exam (FPE); no marks were saved. ${err.message}`);
    }
  }

  function getFpeSubjectOffset(s) {
    const code = String(s).trim().toUpperCase();
    if (code === "PHY" || code === "PHYSICS") return 0;
    if (code === "CHE" || code === "CHEMISTRY") return 1;
    if (code === "MAT" || code === "MATH" || code === "MATHS" || code === "MATHEMATICS") return 2;
    if (code === "CS" || code === "COMP") return 3;
    if (code === "BIO" || code === "BIOLOGY") return 4;
    if (code === "ENG" || code === "ENGLISH") return 5;
    if (code === "PED" || code === "PE") return 6;
    if (code === "ACC" || code === "ACCOUNTANCY") return 0;
    if (code === "BS" || code === "BST" || code === "BUSINESS STUDIES") return 1;
    if (code === "ECO" || code === "ECONOMICS") return 2;
    if (code === "A.MATH" || code === "APP. MATH" || code === "APPLIED MATH") return 3;
    return -1;
  }

  const FPE_BLOCK_START = {
    "CU 2 - I Full": 6,
    "CU 2 - II Full": 13,
    "CU 2 - III Full": 20,
    "CU 2 - IV Full": 27
  };

  const sheetUpdates = [];
  const BLOCK_START_G12 = {
    "CU 1": 3,
    "TE 1": 11,
    "CU 2": 19,
    "CU 2 - I Full": 19,
    "CU 2 - II Full": 19,
    "CU 2 - III Full": 19,
    "CU 2 - IV Full": 19,
    "TE 2": 27
  };
  const BLOCK_START_G10 = {
    "CU 1": 3,
    "TE 1": 10,
    "CU 2 - I Full": 17,
    "CU 2 - II Full": 24,
    "CU 2 - III Full": 31,
    "CU 2 - IV Full": 38,
    "CU 2": 17,
    "TE 2": 45
  };
  // Class XI uses seven subjects, Total and Rank per block. Keep later Full
  // Portion parts beyond the workbook's existing TE 2 block.
  const BLOCK_START_G11 = {
    "CU 1": 6,
    "TE 1": 15,
    "CU 2 - I Full": 24,
    "CU 2 - II Full": 42,
    "CU 2 - III Full": 51,
    "CU 2 - IV Full": 60,
    "CU 2": 24,
    "TE 2": 33
  };
  // Fallback layout for any future grade that has six subjects per exam.
  const BLOCK_START_DEFAULT = {
    "CU 1": 3,
    "TE 1": 10,
    "CU 2 - I Full": 17,
    "CU 2 - II Full": 24,
    "CU 2 - III Full": 31,
    "CU 2 - IV Full": 38,
    "CU 2": 17,
    "TE 2": 45
  };
  const BLOCK_START = isG12 ? BLOCK_START_G12 : (isG11 ? BLOCK_START_G11 : (isG10 ? BLOCK_START_G10 : BLOCK_START_DEFAULT));
  // Grade 12 Commerce tabs keep each Full Portion part in its own stream-tab block
  // (I Full = original CU 2 block at T; II/III/IV Full at AJ, AR, AZ).
  const COMMERCE_CU2_BLOCK_G12 = {
    "CU 2 - I Full": 19,
    "CU 2 - II Full": 35,
    "CU 2 - III Full": 43,
    "CU 2 - IV Full": 51
  };
  const baseCol = (isG12 && isCu2Part) ? FPE_BLOCK_START[effectiveExam]
    : ((isG12 && isCommerce && COMMERCE_CU2_BLOCK_G12[effectiveExam] != null) ? COMMERCE_CU2_BLOCK_G12[effectiveExam] : BLOCK_START[effectiveExam]);
  if (baseCol == null) throw new Error(`Unknown exam or spreadsheet column mapping: ${effectiveExam}`);

  const isSubjectAllowed = (subj) => {
    if (!allowedCodes || !Array.isArray(allowedCodes)) return true;
    const target = toCanonicalSubject(subj);
    return allowedCodes.some(c => toCanonicalSubject(c) === target);
  };

  const savedRolls = new Set();
  let updatedSubjectCells = 0;
  (updates || []).forEach(upd => {
    const roll = String(upd && upd.rollNo || "").trim();
    const rollUpper = roll.toUpperCase();
    if (!roll) throw new Error("A submitted student record is missing its roll number.");
    if (savedRolls.has(rollUpper)) throw new Error(`Duplicate update submitted for ${roll}.`);
    const st = mode.students[roll] || findStudentCI(mode.students, roll);
    if (!st) throw new Error(`Student ${roll} was not found in ${streamName}; no marks were saved.`);
    const targetRow = (isG12 && isCu2Part) ? liveFpeRowMap[rollUpper] : liveRowMap[rollUpper];
    if (!targetRow) {
      const tab = (isG12 && isCu2Part) ? "Full Portion Exam (FPE)" : streamTabName;
      throw new Error(`Student ${roll} was not found in the live ${tab} sheet; no marks were saved.`);
    }
    if (!upd.marks || typeof upd.marks !== "object" || Array.isArray(upd.marks)) {
      throw new Error(`No subject marks were submitted for ${roll}.`);
    }
    const submittedKeys = Object.keys(upd.marks);
    if (!submittedKeys.length) throw new Error(`No subject marks were submitted for ${roll}.`);
    const submittedByCanonical = {};
    submittedKeys.forEach(key => {
      const subject = mode.subjects.find(s => toCanonicalSubject(s) === toCanonicalSubject(key));
      if (!subject) throw new Error(`Unknown subject "${key}" submitted for ${roll}; no marks were saved.`);
      if (!isSubjectAllowed(subject)) throw new Error(`Unauthorized: You are not assigned to edit ${subject}.`);
      const canonical = toCanonicalSubject(subject);
      if (submittedByCanonical[canonical]) throw new Error(`Duplicate subject value submitted for ${roll}: ${subject}.`);
      submittedByCanonical[canonical] = key;
    });

      const subjectCellsBefore = updatedSubjectCells;
      if (!st.marks[effectiveExam]) st.marks[effectiveExam] = {};
      let sum = 0;
      mode.subjects.forEach((s, i) => {
        const submittedKey = submittedByCanonical[toCanonicalSubject(s)];
        if (submittedKey !== undefined) {
          const raw = upd.marks[submittedKey];
          const isAB = String(raw || '').trim().toLowerCase() === 'ab';
          const isEmpty = raw === "" || raw == null || String(raw).trim() === "";
          const parsed = (isEmpty || isAB) ? 0 : Number(raw);
          if ((!isEmpty && !isAB && typeof raw !== 'string' && typeof raw !== 'number') ||
              !Number.isFinite(parsed) || parsed < 0 || parsed > 100) {
            throw new Error(`Invalid mark for ${roll} in ${s}. Enter a number from 0 to 100, AB, or leave it blank.`);
          }
          const val = isAB ? 'AB' : (isEmpty ? '' : parsed);
          st.marks[effectiveExam][s] = val;
          sum += parsed;
          
          if (isG12 && isCu2Part) {
            const fpeOffset = getFpeSubjectOffset(s);
            if (fpeOffset >= 0 && baseCol != null) {
              const colLetter = colIndexToLetter(baseCol + fpeOffset);
              sheetUpdates.push({
                range: `'Full Portion Exam (FPE)'!${colLetter}${targetRow}`,
                values: [[val]]
              });
              updatedSubjectCells++;
            } else {
              throw new Error(`No spreadsheet column is configured for ${s}; no marks were saved.`);
            }
          } else if (baseCol != null) {
            let offset = i;
            if (isG12) {
              if (i < 5) offset = i;
              else if (i === 5) {
                if (streamTabName === "Bio - Maths" && (effectiveExam === "CU 1" || effectiveExam === "TE 2")) {
                  offset = 5;
                } else {
                  offset = 6;
                }
              }
            } else if (isG10) {
              const g10Order = ["ENG", "TAM", "MAT", "SCI", "SOC", "AI"];
              const g10RotMap = {
                "CU 1": 0,
                "TE 1": 1,
                "CU 2 - I Full": 2,
                "CU 2": 2,
                "CU 2 - II Full": 3,
                "TE 2": 0,
                "CU 2 - III Full": 4,
                "CU 2 - IV Full": 5
              };
              const targetCode = toCanonicalSubject(s);
              const g10Idx = g10Order.indexOf(targetCode);
              const g10Rot = g10RotMap[effectiveExam] != null ? g10RotMap[effectiveExam] : 0;
              if (g10Idx >= 0) {
                offset = (g10Idx - g10Rot + 6) % 6;
              }
            }
            const colLetter = colIndexToLetter(baseCol + offset);
            sheetUpdates.push({
              range: `'${streamTabName}'!${colLetter}${targetRow}`,
              values: [[val]]
            });
            updatedSubjectCells++;
          }
        } else if (st.marks[effectiveExam][s] != null) {
          const existing = st.marks[effectiveExam][s];
          const parsed = (existing === "" || existing === "AB" || String(existing).trim().toLowerCase() === "ab") ? 0 : parseFloat(existing);
          if (!isNaN(parsed)) sum += parsed;
        }
      });
      st.marks[effectiveExam].Total = sum;
      if (effectiveExam === "CU 2 - I Full") {
        st.marks["CU 2"] = st.marks["CU 2 - I Full"];
      }

      // Always write Total column back to stream tab in Google Sheets (for non-FPE)
      if (baseCol != null && !(isG12 && isCu2Part)) {
        let totalOffset = isG11 ? 7 : 6;
        if (isG12) {
          if (streamTabName === "Bio - Maths" && (effectiveExam === "CU 1" || effectiveExam === "TE 2")) {
            totalOffset = 6;
          } else {
            totalOffset = 7;
          }
        }
        const totalColLetter = colIndexToLetter(baseCol + totalOffset);
        sheetUpdates.push({
          range: `'${streamTabName}'!${totalColLetter}${targetRow}`,
          values: [[sum]]
        });

        // For Grade 12 (with 5 academic subjects + PED), also update Total of 500 at baseCol + 5
        if (isG12 && !(streamTabName === "Bio - Maths" && (effectiveExam === "CU 1" || effectiveExam === "TE 2"))) {
          let sum500 = 0;
          mode.subjects.forEach((s, idx) => {
            if (idx < 5 && st.marks[effectiveExam][s] != null) {
              const ev = st.marks[effectiveExam][s];
              const ep = (ev === "" || ev === "AB" || String(ev).trim().toLowerCase() === "ab") ? 0 : parseFloat(ev);
              if (!isNaN(ep)) sum500 += ep;
            }
          });
          const total500ColLetter = colIndexToLetter(baseCol + 5);
          sheetUpdates.push({
            range: `'${streamTabName}'!${total500ColLetter}${targetRow}`,
            values: [[sum500]]
          });
        }
      }

      // Also sync total in PE - Analysis tab in Google Sheets (Grade 12 only)
      if (peMode && isG12) {
        const peSt = peMode.students[roll] || findStudentCI(peMode.students, roll);
        const peTargetRow = livePeRowMap[rollUpper];
        if (peSt && peTargetRow) {
          if (!peSt.exams[effectiveExam]) peSt.exams[effectiveExam] = {};
          peSt.exams[effectiveExam].total = sum;
          if (PE_COLS[effectiveExam] != null) {
            const peColLetter = colIndexToLetter(PE_COLS[effectiveExam]);
            sheetUpdates.push({
              range: `'PE - Analysis'!${peColLetter}${peTargetRow}`,
              values: [[sum]]
            });
          }
        }
      }
    if (updatedSubjectCells === subjectCellsBefore) throw new Error(`No writable subject marks were found for ${roll}; no marks were saved.`);
    savedRolls.add(rollUpper);
  });

  if (savedRolls.size !== updates.length) throw new Error("The spreadsheet save did not include every submitted student.");
  await writeToBothSheets(sheets, grade, sheetUpdates);

  recalculateRanksAndStats(data);
  return { success: true, count: savedRolls.size, updatedCells: sheetUpdates.length };
}

async function updatePeTotals(updates, grade) {
  if (!Array.isArray(updates) || updates.length === 0) throw new Error("No PE totals were submitted for saving.");
  if (String(grade || "12").trim() !== "12") throw new Error("PE Analysis totals can only be saved for Grade 12.");
  const sheets = await getSheetsClient();
  if (!sheets) {
    throw new Error("Google Sheets API credentials (GOOGLE_SERVICE_ACCOUNT_EMAIL / GOOGLE_PRIVATE_KEY) are missing in Netlify environment variables.");
  }

  const data = structuredClone(await reportApi.getData(grade));
  const peMode = data.modes["PE - Analysis"];
  if (!peMode) throw new Error("PE - Analysis mode not found");

  const primaryId = getSpreadsheetId(grade);
  const livePeRowMap = {};
  try {
    const peRes = await sheets.spreadsheets.values.get({
      spreadsheetId: primaryId,
      range: `'PE - Analysis'!A1:B150`
    });
    const peRows = peRes.data.values || [];
    peRows.forEach((r, idx) => {
      const rNo = String(r[1] || r[0] || '').trim().toUpperCase();
      if (rNo) livePeRowMap[rNo] = idx + 1;
    });
  } catch (e) {
    throw new Error(`Could not verify student rows in PE - Analysis; no PE totals were saved. ${e.message}`);
  }

  const sheetUpdates = [];
  const PE_COLS = { "CU 1": 6, "TE 1": 8, "TE 2": 12 }; // Total column 0-indexed index
  const savedRolls = new Set();

  (updates || []).forEach(upd => {
    const roll = String(upd && upd.rollNo || "").trim();
    const rollUpper = roll.toUpperCase();
    const peSt = peMode.students[roll] || findStudentCI(peMode.students, roll);
    const targetRow = livePeRowMap[rollUpper];
    if (!roll || !peSt || !targetRow) throw new Error(`Could not verify PE Analysis student ${roll || "(missing roll number)"}; no PE totals were saved.`);
    if (!upd.exams || typeof upd.exams !== "object") throw new Error(`No PE totals were submitted for ${roll}.`);
    const submittedExams = Object.keys(upd.exams);
    if (!submittedExams.length) throw new Error(`No PE totals were submitted for ${roll}.`);
    submittedExams.forEach(ex => {
      if (PE_COLS[ex] == null) throw new Error(`PE Analysis cannot save ${ex} totals.`);
      const raw = upd.exams[ex];
      const val = (raw === "" || raw == null || String(raw).toLowerCase() === "ab") ? 0 : Number(raw);
      if (!Number.isFinite(val)) throw new Error(`Invalid PE total for ${roll} in ${ex}.`);
      if (!peSt.exams[ex]) peSt.exams[ex] = {};
      peSt.exams[ex].total = val;

      const colLetter = colIndexToLetter(PE_COLS[ex]);
      sheetUpdates.push({ range: `'PE - Analysis'!${colLetter}${targetRow}`, values: [[val]] });

      const streamNames = data.rollIndex[roll] || data.rollIndex[rollUpper] || [];
      streamNames.forEach(sn => {
        if (sn !== "PE - Analysis" && data.modes[sn] && data.modes[sn].students[roll]) {
          const st = data.modes[sn].students[roll];
          if (!st.marks[ex]) st.marks[ex] = {};
          st.marks[ex].Total = peSt.exams[ex].total;
        }
      });
    });
    savedRolls.add(rollUpper);
  });

  await writeToBothSheets(sheets, grade, sheetUpdates);

  recalculateRanksAndStats(data);
  return { success: true, count: savedRolls.size, updatedCells: sheetUpdates.length };
}

function findStudentCI(studentsMap, roll) {
  for (const k in studentsMap) {
    if (k.toUpperCase() === roll.toUpperCase()) return studentsMap[k];
  }
  return null;
}

async function updateMentorLinks(examName, updates, grade) {
  if (!Array.isArray(updates) || updates.length === 0) throw new Error("No mentor links were submitted for saving.");
  const sheets = await getSheetsClient();
  if (!sheets) {
    throw new Error("Google Sheets API credentials (GOOGLE_SERVICE_ACCOUNT_EMAIL / GOOGLE_PRIVATE_KEY) are missing in Netlify environment variables.");
  }

  const data = await reportApi.getData(grade);
  const peMode = data.modes["PE - Analysis"];
  if (!peMode) throw new Error("Could not load student list for Mentor Report updates.");

  const primaryId = getSpreadsheetId(grade);
  const liveMentorRowMap = {};
  try {
    const mRes = await sheets.spreadsheets.values.get({
      spreadsheetId: primaryId,
      range: `'Mentor Report'!A1:B150`
    });
    const mRows = mRes.data.values || [];
    mRows.forEach((r, idx) => {
      const rNo = String(r[1] || r[0] || '').trim().toUpperCase();
      if (rNo) liveMentorRowMap[rNo] = idx + 1;
    });
  } catch (e) {
    throw new Error(`Could not verify student rows in Mentor Report; no links were saved. ${e.message}`);
  }

  const sheetUpdates = [];
  const EXAM_IDX = EXAMS.indexOf(examName);
  if (EXAM_IDX === -1) throw new Error(`Unknown exam: ${examName}`);
  const baseCol = 3 + EXAM_IDX; // 0-indexed column
  const savedRolls = new Set();

  (updates || []).forEach(upd => {
    const roll = String(upd && upd.rollNo || "").trim();
    const rollUpper = roll.toUpperCase();
    if (!roll) throw new Error("A submitted mentor link is missing its roll number.");
    const mentorNode = data.mentorLinks[roll] || data.mentorLinks[rollUpper];
    const targetRow = liveMentorRowMap[rollUpper];
    if (!mentorNode || !targetRow) throw new Error(`Could not verify Mentor Report student ${roll}; no links were saved.`);
    if (!upd.marks || upd.marks["Link"] === undefined) throw new Error(`No mentor link was submitted for ${roll}.`);
    const colLetter = colIndexToLetter(baseCol);
    sheetUpdates.push({ range: `'Mentor Report'!${colLetter}${targetRow}`, values: [[upd.marks["Link"] || ""]] });
    savedRolls.add(rollUpper);
  });

  await writeToBothSheets(sheets, grade, sheetUpdates);

  return { success: true, count: savedRolls.size, updatedCells: sheetUpdates.length };
}

async function processExcelUpload(base64Data) {
  if (!XLSX) {
    XLSX = require('xlsx');
  }
  const buffer = Buffer.from(base64Data, 'base64');
  const workbook = XLSX.read(buffer, { type: 'buffer' });

  const data = await reportApi.getData();
  let updatedCount = 0;

  STREAMS.forEach(streamName => {
    if (workbook.Sheets[streamName]) {
      const sheet = workbook.Sheets[streamName];
      const rows = XLSX.utils.sheet_to_json(sheet, { header: 1 });
      if (!rows || rows.length < 3) return;

      const mode = data.modes[streamName];
      if (!mode) return;

      // Block start mapping: CU 1=3, TE 1=10, TE 2=24
      const BLOCK_START = { "CU 1": 3, "TE 1": 10, "TE 2": 24 };

      rows.forEach(r => {
        const sNo = r[0];
        const roll = String(r[1] || '').trim();
        if (!roll || isNaN(parseFloat(sNo))) return;

        const st = mode.students[roll] || findStudentCI(mode.students, roll);
        if (!st) return;

        EXAMS.forEach(exn => {
          const base = BLOCK_START[exn];
          if (base == null) return;

          if (!st.marks[exn]) st.marks[exn] = {};
          let sum = 0;
          mode.subjects.forEach((s, idx) => {
            const valRaw = r[base + idx];
            const isAB = String(valRaw || '').trim().toLowerCase() === 'ab';
            const val = (valRaw == null || valRaw === '' || isAB) ? null : parseFloat(valRaw);
            st.marks[exn][s] = isAB ? 'AB' : val;
            if (val != null && !isNaN(val)) sum += val;
          });
          const totRaw = r[base + 6];
          st.marks[exn].Total = (totRaw != null && !isNaN(parseFloat(totRaw))) ? parseFloat(totRaw) : sum;

          // Sync PE - Analysis
          const peMode = data.modes["PE - Analysis"];
          if (peMode) {
            const peSt = peMode.students[roll] || findStudentCI(peMode.students, roll);
            if (peSt) {
              if (!peSt.exams[exn]) peSt.exams[exn] = {};
              peSt.exams[exn].total = st.marks[exn].Total;
            }
          }
        });
        updatedCount++;
      });
    }
  });

  recalculateRanksAndStats(data);
  return { success: true, updatedStudents: updatedCount };
}

function recalculateRanksAndStats(data) {
  const peMode = data.modes["PE - Analysis"];
  if (!peMode) return;

  const domainGroups = {};
  Object.keys(peMode.students).forEach(roll => {
    const st = peMode.students[roll];
    const dom = (st.stream || []).join("-");
    st.domainName = dom;
    if (!domainGroups[dom]) domainGroups[dom] = [];
    domainGroups[dom].push(st);
  });

  EXAMS.forEach(exn => {
    peMode.conducted[exn] = true;
    // 1. Domain (stream) ranks
    Object.keys(domainGroups).forEach(dom => {
      const arr = domainGroups[dom].filter(st => st.exams[exn] && st.exams[exn].total > 0);
      arr.sort((a, b) => b.exams[exn].total - a.exams[exn].total);
      let prevTot = -1, prevRk = 1;
      arr.forEach((st, i) => {
        const tot = st.exams[exn].total;
        if (tot !== prevTot) { prevRk = i + 1; prevTot = tot; }
        st.exams[exn].domainRank = prevRk;
        st.exams[exn].domainSize = domainGroups[dom].length;
      });
    });

    // 2. School-wide overall ranks directly from total marks
    const allSts = Object.keys(peMode.students).map(r => peMode.students[r]);
    const validAll = allSts.filter(st => st.exams[exn] && st.exams[exn].total > 0);
    validAll.sort((a, b) => b.exams[exn].total - a.exams[exn].total);
    let sPrevTot = -1, sPrevRk = 1;
    validAll.forEach((st, i) => {
      const tot = st.exams[exn].total;
      if (tot !== sPrevTot) { sPrevRk = i + 1; sPrevTot = tot; }
      st.exams[exn].rank = sPrevRk;
    });

    allSts.forEach(st => {
      if (!st.exams[exn] || !st.exams[exn].total || st.exams[exn].total <= 0) {
        if (st.exams[exn]) {
          st.exams[exn].rank = null;
          st.exams[exn].domainRank = null;
        }
      }
    });
  });
}

/* ── PE Analysis ── returns totals, ranks, and score-range stats ── */
async function getPeAnalysis(grade, forceFresh) {
  const data = await reportApi.getData(grade, forceFresh);
  const pe = data.modes["PE - Analysis"];
  if (!pe) throw new Error("PE - Analysis mode not found");

  const students = [];
  for (const roll in pe.students) {
    const st = pe.students[roll];
    const row = {
      sNo: st.sNo,
      rollNo: st.rollNo,
      name: st.name,
      stream: (st.stream || []).join(", ") || st.domainName || "-",
      exams: {}
    };
    EXAMS.forEach(ex => {
      const e = st.exams && st.exams[ex];
      row.exams[ex] = {
        total: e ? (e.total || 0) : 0,
        domainRank: e ? (e.domainRank || null) : null,
        domainSize: e ? (e.domainSize || null) : null,
        rank: e ? (e.rank || null) : null
      };
    });
    students.push(row);
  }

  students.sort((a, b) => (a.sNo || 0) - (b.sNo || 0));

  // Score range buckets per exam
  const RANGES = [
    { label: ">= 550",    min: 550, max: Infinity },
    { label: "500 - 549", min: 500, max: 549 },
    { label: "400 - 499", min: 400, max: 499 },
    { label: "300 - 399", min: 300, max: 399 },
    { label: "<= 299",    min: 0,   max: 299 }
  ];

  const stats = {};
  EXAMS.forEach(ex => {
    const totals = students.map(s => s.exams[ex].total).filter(t => t > 0);
    stats[ex] = {
      max: totals.length ? Math.max(...totals) : 0,
      min: totals.length ? Math.min(...totals) : 0,
      ranges: RANGES.map(r => ({
        label: r.label,
        count: totals.filter(t => t >= r.min && t <= r.max).length
      }))
    };
  });

  return {
    exams: EXAMS,
    students: students,
    stats: stats,
    classSize: pe.classSize
  };
}

module.exports = { getTeacherData, updateStudentMarks, processExcelUpload, getPeAnalysis, updatePeTotals, updateMentorLinks };

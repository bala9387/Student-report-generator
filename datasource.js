/* Live data source — reads the Google Sheet directly (read-only) so any change
   in the sheet is reflected on the web. Falls back to the bundled snapshot
   (data.js -> window.REPORT_DATA) when the sheet can't be reached (e.g. offline
   or opened from file://, where Google does not grant CORS to a null origin).

   Nothing here writes to the sheet. */
(function (root) {
  "use strict";

  var GRADE_SHEETS = {
    "10": "1am96_5JYsPAzLM4XZ-J4pIiUCizvInuk0AqxO1PAyUY",
    "11": "1cDEw2sfKvxHNol-o4ZNrXZmapM75iHYzHIi71plO-7Y",
    "12": "16TMqtxp-U9BU6w8Zn6anHD9mdHvD23BOyf38nZa7f50"
  };
  var currentGrade = "12";

  function getSheetId(grade) {
    var g = String(grade || currentGrade).trim();
    if (g === "10" || g === "X") return GRADE_SHEETS["10"];
    if (g === "11" || g === "XI") return GRADE_SHEETS["11"];
    return GRADE_SHEETS["12"];
  }

  var GRADE_GROUPS = {
    "10": ["10 H", "10 M", "10 S"],
    "11": ["PCBM", "PCCM", "PCBC", "A.Math", "CS"],
    "12": ["Bio - Maths", "Bio - CS", "Maths - CS", "Applied Math", "CS"]
  };

  var STREAM_ALIAS = {
    "10 H": "X Harmony",
    "10 M": "X Melody",
    "10 S": "X Symphony",
    "PCBM": "Bio - Maths",
    "PCCM": "Maths - CS",
    "PCBC": "Bio - CS",
    "A.Math": "Applied Math",
    "Bio-Math": "Bio - Maths",
    "Math-CS": "Maths - CS",
    "Bio-CS": "Bio - CS",
    "Applied-Math": "Applied Math"
  };

  function getGradeGroups(grade) {
    var g = String(grade || currentGrade).trim();
    if (g === "10" || g === "X") return GRADE_GROUPS["10"];
    if (g === "11" || g === "XI") return GRADE_GROUPS["11"];
    return GRADE_GROUPS["12"];
  }

  function getGradeTabs(grade) {
    var g = String(grade || currentGrade).trim();
    if (g === "10" || g === "X") {
      return ["Rank wise", "PE - Analysis", "Mentor Report"].concat(getGradeGroups(grade));
    }
    return ["PE - Analysis", "Rankwise", "Sheet1", "Mentor Report", "Full Portion Exam (FPE)"].concat(getGradeGroups(grade));
  }

  var EXAMS = ["CU 1", "TE 1", "CU 2 - I Full", "CU 2 - II Full", "CU 2 - III Full", "CU 2 - IV Full", "TE 2"];
  // 0-indexed start column of each exam block in a group tab (6 subjects + Total)
  var BLOCK_START = {
    "CU 1": 3,
    "TE 1": 10,
    "CU 2 - I Full": 17,
    "CU 2 - II Full": 24,
    "CU 2 - III Full": 31,
    "CU 2 - IV Full": 38,
    // TE 2 (Second Half) has its own block after IV Full; it used to share 24 with II Full.
    "TE 2": 45
  };
  // Class XI tabs have seven subject columns (including Tamil), then Total and
  // Rank. The existing workbook has CU 1, TE 1, I Full and TE 2; later Full
  // Portion parts use separate blocks after TE 2 so they cannot overwrite it.
  var BLOCK_START_G11 = {
    "CU 1": 6,
    "TE 1": 15,
    "CU 2 - I Full": 24,
    "CU 2 - II Full": 42,
    "CU 2 - III Full": 51,
    "CU 2 - IV Full": 60,
    "TE 2": 33
  };
  // Grade 12 has 8 columns per exam block (5 subjects + Total of 500 + PED + Total)
  var BLOCK_START_G12 = {
    "CU 1": 3,
    "TE 1": 11,
    "CU 2": 19,
    "CU 2 - I Full": 19,
    "CU 2 - II Full": 19,
    "CU 2 - III Full": 19,
    "CU 2 - IV Full": 19,
    "TE 2": 27
  };
  // Grade 12 Full Portion Exam (FPE) block start columns (7 subjects: PHY, CHE, MAT, CS, BIO, ENG, PED)
  var FPE_BLOCK_START = {
    "CU 2 - I Full": 6,
    "CU 2 - II Full": 13,
    "CU 2 - III Full": 20,
    "CU 2 - IV Full": 27
  };
  // Grade 12 Commerce tabs (Applied Math, CS): each Full Portion part has its own
  // 8-column block in the stream tab (Acc, Bs, Eco, A.Math/Cs, Eng, Total of 500, PE, Total).
  // I Full is the original "CU 2" block (T); II/III/IV Full were added at AJ, AR, AZ.
  var COMMERCE_CU2_BLOCK_G12 = {
    "CU 2 - I Full": 19,
    "CU 2 - II Full": 35,
    "CU 2 - III Full": 43,
    "CU 2 - IV Full": 51
  };
  // 0-indexed (total, rank) columns per exam in the PE - Analysis tab
  var PE_COLS = {
    "CU 1": [6, 7],
    "TE 1": [8, 9],
    "CU 2": [10, 11],
    "TE 2": [12, 13]
  };
  var SUBJECT_FULL = {
    PHY: "Physics", CHE: "Chemistry", MAT: "Mathematics", BIO: "Biology",
    CS: "Computer Science", ENG: "English", PED: "Physical Education",
    Acc: "Accountancy", Bs: "Business Studies", Eco: "Economics",
    "A.Math": "Applied Mathematics", Eng: "English", PE: "Physical Education", Cs: "Computer Science",
    Tam: "Tamil", Math: "Mathematics", Sci: "Science", Sco: "Social Science", AI: "Artificial Intelligence",
    TAM: "Tamil", MATH: "Mathematics", Maths: "Mathematics", SCI: "Science", SOC: "Social Science",
    HIN: "Hindi", Hin: "Hindi", Hindi: "Hindi", Tamil: "Tamil", Physics: "Physics", Chemistry: "Chemistry",
    Biology: "Biology", Mathematics: "Mathematics", "Physical Education": "Physical Education",
    Accountancy: "Accountancy", "Business Studies": "Business Studies", Economics: "Economics",
    ACC: "Accountancy", BS: "Business Studies", BST: "Business Studies", ECO: "Economics",
    "A.MATH": "Applied Mathematics", "APP. MATH": "Applied Mathematics", "App. Math": "Applied Mathematics",
    "Applied Math": "Applied Mathematics", "Applied Mathematics": "Applied Mathematics",
    SST: "Social Science", Social: "Social Science", FRE: "French", French: "French",
    Total: "Total Score", Rank: "Class Rank", Link: "Google Drive URL"
  };

  function getSubjectFullName(code) {
    if (!code) return "";
    var str = String(code).trim();
    if (SUBJECT_FULL[str]) return SUBJECT_FULL[str];
    var upper = str.toUpperCase();
    if (SUBJECT_FULL[upper]) return SUBJECT_FULL[upper];
    var clean = upper.replace(/[^A-Z0-9.]/g, "");
    if (SUBJECT_FULL[clean]) return SUBJECT_FULL[clean];

    if (/^PHY(\b|S|\.|\s)/i.test(str) || upper === "PHY") return "Physics";
    if (/^CHE(\b|M|\.|\s)/i.test(str) || upper === "CHE") return "Chemistry";
    if (/^BIO(\b|L|\.|\s)/i.test(str) || upper === "BIO") return "Biology";
    if (/^MAT(\b|H|\.|\s)/i.test(str) || /^MATH/i.test(str) || upper === "MAT") return "Mathematics";
    if (/^ENG(\b|L|\.|\s)/i.test(str) || upper === "ENG") return "English";
    if (/^(PED|PE\b|PHY.*EDU)/i.test(str)) return "Physical Education";
    if (/^(CS|COMP)/i.test(str)) return "Computer Science";
    if (/^ACC/i.test(str)) return "Accountancy";
    if (/^(BS|BST|BUS)/i.test(str)) return "Business Studies";
    if (/^ECO/i.test(str)) return "Economics";
    if (/^A.*MAT/i.test(str)) return "Applied Mathematics";
    if (/^TAM/i.test(str)) return "Tamil";
    if (/^HIN/i.test(str)) return "Hindi";
    if (/^SCI/i.test(str)) return "Science";
    if (/^(SOC|SCO|SST|SOCIAL)/i.test(str)) return "Social Science";
    if (/^AI\b|ARTIFICIAL/i.test(str)) return "Artificial Intelligence";
    if (/^FRE/i.test(str)) return "French";

    return str;
  }

  function toCanonical(subj) {
    if (!subj) return "";
    var s = String(subj).trim();
    var u = s.toUpperCase().replace(/[^A-Z0-9.]/g, "");
    if (u === "ENG" || u === "ENGLISH") return "ENG";
    if (u === "PED" || u === "PE" || /^PHY.*ED/i.test(s)) return "PED";
    if (u === "PHY" || u === "PHYSICS") return "PHY";
    if (u === "CHE" || u === "CHEMISTRY") return "CHE";
    if (u === "A.MATH" || u === "AMATH" || /^APP.*MAT/i.test(s)) return "A.Math";
    if (u === "MAT" || u === "MATH" || u === "MATHS" || u === "MATHEMATICS") return "MAT";
    if (u === "BIO" || u === "BIOLOGY") return "BIO";
    if (u === "CS" || u === "COMP" || u === "COMPUTERSCIENCE") return "CS";
    if (u === "AI" || /ARTIFICIAL/i.test(s)) return "AI";
    if (u === "ACC" || u === "ACCOUNTANCY") return "Acc";
    if (u === "BS" || u === "BST" || u === "BUSINESS" || /BUSINESS/i.test(s)) return "Bs";
    if (u === "ECO" || u === "ECONOMICS") return "Eco";
    if (u === "TAM" || u === "TAMIL" || u === "L2" || u === "HIN" || u === "HINDI") return "TAM";
    if (u === "SOC" || u === "SCO" || u === "SST" || /^SOC/i.test(s)) return "SOC";
    if (u === "SCI" || u === "SCIENCE" || /SCIENCE/i.test(s)) return "SCI";
    return s;
  }

  function isPhysicalEducation(code) {
    if (!code) return false;
    var c = String(code).trim().toUpperCase();
    if (c === "PED" || c === "PE") return true;
    var full = getSubjectFullName(code);
    return full === "Physical Education" || /^(PED|PE\b|PHY.*EDU)/i.test(full);
  }

  function tabUrl(name, grade) {
    var sid = getSheetId(grade);
    return "https://docs.google.com/spreadsheets/d/" + sid +
      "/gviz/tq?tqx=out:csv&sheet=" + encodeURIComponent(name) +
      "&t=" + Date.now(); // cache-bust so edits show up
  }

  // ---- CSV parsing (RFC-4180-ish: quotes, escaped quotes, CRLF) ----
  function parseCSV(text) {
    var rows = [], row = [], field = "", i = 0, inQ = false, c;
    while (i < text.length) {
      c = text[i];
      if (inQ) {
        if (c === '"') {
          if (text[i + 1] === '"') { field += '"'; i += 2; continue; }
          inQ = false; i++; continue;
        }
        field += c; i++; continue;
      }
      if (c === '"') { inQ = true; i++; continue; }
      if (c === ",") { row.push(field); field = ""; i++; continue; }
      if (c === "\r") { i++; continue; }
      if (c === "\n") { row.push(field); rows.push(row); row = []; field = ""; i++; continue; }
      field += c; i++;
    }
    row.push(field); rows.push(row);
    return rows;
  }

  function isNum(v) {
    if (v == null) return false;
    var s = String(v).trim();
    return s !== "" && /^-?\d+(\.\d+)?$/.test(s);
  }
  function num(v) { return isNum(v) ? parseFloat(String(v).trim()) : null; }
  function cell(row, i) { return (row && i < row.length) ? row[i] : ""; }

  function studentRows(rows) {
    var out = [], started = false;
    for (var r = 0; r < rows.length; r++) {
      var a = String(cell(rows[r], 0)).trim();
      var b = String(cell(rows[r], 1)).trim();
      if (isNum(a) && b !== "") { 
        rows[r].rowIndex = r + 1; // 1-indexed for Google Sheets A1 notation
        out.push(rows[r]); 
        started = true; 
      }
      else if (started && a !== "") break; // reached a summary/label row
    }
    return out;
  }

  function midrankPct(values, x) {
    var n = values.length;
    if (!n || x == null) return null;
    var below = 0, equal = 0;
    for (var i = 0; i < n; i++) { if (values[i] < x) below++; else if (values[i] === x) equal++; }
    return Math.round(100 * (below + 0.5 * equal) / n);
  }

  // ---- build the REPORT_DATA structure from raw sheet rows ----
  function buildData(sheets, grade) {
    var groups = getGradeGroups(grade);
    var peRows = studentRows(sheets["PE - Analysis"] || sheets["Rankwise"] || sheets["Rank wise"] || sheets["Sheet1"] || sheets["All sec"] || []);
    var peStudents = {};
    var rollIndex = {}; // rollNo -> array of mode names

    function addIndex(roll, modeName) {
      var r = roll.toUpperCase();
      if (!rollIndex[r]) rollIndex[r] = [];
      if (rollIndex[r].indexOf(modeName) === -1) rollIndex[r].push(modeName);
    }

    // Parse PE - Analysis
    var peClass = {};
    EXAMS.forEach(function (ex) { peClass[ex] = []; });

    peRows.forEach(function (row) {
      var roll = String(cell(row, 1)).trim();
      var name = String(cell(row, 2)).trim();
      var streamStr = String(cell(row, 3)).trim() + " " + String(cell(row, 4)).trim() + " " + String(cell(row, 5)).trim();
      var stream = streamStr.split(/\s+/).filter(Boolean);

      // Grade 10 roll prefixes identify sections; higher grades use subject streams.
      var rollUpper = roll.toUpperCase();
      if ((grade === "10" || grade === "X") && /^26(X)?H/i.test(rollUpper)) {
        stream = ["10 H"];
      } else if ((grade === "10" || grade === "X") && /^26(X)?M/i.test(rollUpper)) {
        stream = ["10 M"];
      } else if ((grade === "10" || grade === "X") && /^26(X)?S/i.test(rollUpper)) {
        stream = ["10 S"];
      }

      var exams = {};
      EXAMS.forEach(function (ex) {
        var cols = PE_COLS[ex];
        if (cols && cols[0] != null) {
          var tot = num(cell(row, cols[0]));
          var rk = num(cell(row, cols[1]));
          exams[ex] = { total: tot == null ? 0 : tot, rank: rk };
          if (tot != null) peClass[ex].push(tot);
        } else {
          exams[ex] = { total: 0, rank: null };
        }
      });

      peStudents[roll] = { rollNo: roll, sNo: num(cell(row, 0)), name: name, stream: stream, exams: exams, rowIdx: row.rowIndex };
      addIndex(roll, "PE - Analysis");
    });

    // -------------------------------------
    // Compute domain (stream) ranks per exam
    // Group students by domain (e.g. Bio-Maths)
    var domainGroups = {};
    Object.keys(peStudents).forEach(function (r) {
      var st = peStudents[r];
      var dom = (st.stream || []).join("-");
      st.domainName = STREAM_ALIAS[dom] || dom;
      if (!domainGroups[dom]) domainGroups[dom] = [];
      domainGroups[dom].push(st);
    });

    EXAMS.forEach(function (exn) {
      // 1. Domain (stream) ranks per exam
      Object.keys(domainGroups).forEach(function (dom) {
        var arr = domainGroups[dom].filter(function (st) {
          return st.exams[exn] && st.exams[exn].total > 0;
        });
        arr.sort(function(a, b) { return b.exams[exn].total - a.exams[exn].total; });
        var prevTot = -1, prevRk = 1;
        arr.forEach(function(st, i) {
          var tot = st.exams[exn].total;
          if (tot !== prevTot) {
            prevRk = i + 1;
            prevTot = tot;
          }
          st.exams[exn].domainRank = prevRk;
          st.exams[exn].domainSize = domainGroups[dom].length;
        });
      });

      // 2. School-wide overall ranks per exam calculated directly from total marks
      var allStudents = Object.keys(peStudents).map(function(r) { return peStudents[r]; });
      var validStudents = allStudents.filter(function (st) {
        return st.exams[exn] && st.exams[exn].total > 0;
      });
      validStudents.sort(function (a, b) { return b.exams[exn].total - a.exams[exn].total; });
      var sPrevTot = -1, sPrevRk = 1;
      validStudents.forEach(function (st, i) {
        var tot = st.exams[exn].total;
        if (tot !== sPrevTot) {
          sPrevRk = i + 1;
          sPrevTot = tot;
        }
        st.exams[exn].rank = sPrevRk;
      });

      allStudents.forEach(function (st) {
        if (!st.exams[exn] || !st.exams[exn].total || st.exams[exn].total <= 0) {
          if (st.exams[exn]) {
            st.exams[exn].rank = null;
            st.exams[exn].domainRank = null;
          }
        }
      });
    });
    // -------------------------------------

    var peConducted = {}, peTopper = {};
    EXAMS.forEach(function (exn) {
      var mx = peClass[exn].reduce(function (a, b) { return Math.max(a, b); }, 0);
      peConducted[exn] = mx > 0;
      peTopper[exn] = mx > 0 ? { total: mx } : null;
    });

    var modes = {};
    modes["PE - Analysis"] = {
      type: "analysis", label: "PE - Analysis", exams: EXAMS, conducted: peConducted,
      classSize: peRows.length, topper: peTopper, students: peStudents
    };

    var DEFAULT_SUBJECTS = {
      "Bio - Maths": ["PHY", "CHE", "MAT", "BIO", "ENG", "PED"],
      "Bio - CS": ["PHY", "CHE", "CS", "BIO", "ENG", "PED"],
      "Maths - CS": ["PHY", "CHE", "MAT", "CS", "ENG", "PED"],
      "Applied Math": ["Acc", "Bs", "Eco", "A.Math", "ENG", "PED"],
      "CS": ["Acc", "Bs", "Eco", "CS", "ENG", "PED"],
      "PCBM": ["PHY", "CHE", "MAT", "BIO", "ENG", "PED"],
      "PCCM": ["PHY", "CHE", "MAT", "CS", "ENG", "PED"],
      "PCBC": ["PHY", "CHE", "CS", "BIO", "ENG", "PED"],
      "A.Math": ["Acc", "Bs", "Eco", "A.Math", "ENG", "PED"],
      "X Harmony": ["ENG", "TAM", "MAT", "SCI", "SOC", "AI"],
      "X Melody": ["ENG", "TAM", "MAT", "SCI", "SOC", "AI"],
      "X Symphony": ["ENG", "TAM", "MAT", "SCI", "SOC", "AI"],
      "10 H": ["ENG", "TAM", "MAT", "SCI", "SOC", "AI"],
      "10 M": ["ENG", "TAM", "MAT", "SCI", "SOC", "AI"],
      "10 S": ["ENG", "TAM", "MAT", "SCI", "SOC", "AI"]
    };
    var G11_SUBJECTS = {
      "Bio - Maths": ["PHY", "CHE", "MAT", "BIO", "ENG", "TAM", "PED"],
      "Maths - CS": ["PHY", "CHE", "MAT", "CS", "ENG", "TAM", "PED"],
      "Bio - CS": ["PHY", "CHE", "CS", "BIO", "ENG", "TAM", "PED"],
      "Applied Math": ["ENG", "Eco", "Bs", "Acc", "A.Math", "TAM", "PED"],
      "CS": ["ENG", "Eco", "Bs", "Acc", "CS", "TAM", "PED"]
    };

    // ---- group tabs ----
    groups.forEach(function (g) {
      var rows = sheets[g];
      if (!rows || !rows.length) return;
      // subject codes: header row is the row directly above the first student row
      var firstIdx = 0;
      for (var r = 0; r < rows.length; r++) {
        if (isNum(cell(rows[r], 0)) && String(cell(rows[r], 1)).trim() !== "") { firstIdx = r; break; }
      }
      var header = rows[firstIdx - 1] || rows[0];
      var modeLabel = STREAM_ALIAS[g] || g;
      var isClass11 = (String(grade || "").trim() === "11" || String(grade || "").trim() === "XI");
      var defaultSubs = (isClass11 && G11_SUBJECTS[modeLabel]) || DEFAULT_SUBJECTS[modeLabel] || DEFAULT_SUBJECTS[g] || [];
      var subjects = [];
      if (defaultSubs && defaultSubs.length > 0) {
        subjects = defaultSubs.slice();
      } else {
        for (var c = BLOCK_START["CU 1"]; c < BLOCK_START["CU 1"] + 6; c++) {
          var rawCell = cell(header, c);
          var rawSub = (rawCell == null || rawCell === undefined) ? "" : String(rawCell).trim().split(/\s+/).pop();
          var subIdx = c - BLOCK_START["CU 1"];
          var subName = (rawSub && rawSub !== "undefined" && rawSub !== "null") ? rawSub : (defaultSubs[subIdx] || ("SUB" + (subIdx + 1)));
          subjects.push(subName);
        }
      }

      var srows = studentRows(rows);
      var students = {};
      var dist = {}, distTotal = {};
      EXAMS.forEach(function (ex) { dist[ex] = {}; subjects.forEach(function (s) { dist[ex][s] = []; }); distTotal[ex] = []; });

      var isClass12 = (String(grade || "").trim() === "12" || String(grade || "").trim() === "XII" || !grade);
      var isClass10 = (String(grade || "").trim() === "10" || String(grade || "").trim() === "X");
      var activeBlock = isClass12 ? BLOCK_START_G12 : (isClass11 ? BLOCK_START_G11 : BLOCK_START);

      var fpeRows = (isClass12 && sheets["Full Portion Exam (FPE)"]) ? studentRows(sheets["Full Portion Exam (FPE)"]) : [];
      var fpeByRoll = {};
      fpeRows.forEach(function (fr) {
        var rNo = String(cell(fr, 1)).trim().toUpperCase();
        if (rNo) fpeByRoll[rNo] = fr;
      });

      function getFpeSubjectOffset(s) {
        var code = String(s).trim().toUpperCase();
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

      srows.forEach(function (row) {
        var roll = String(cell(row, 1)).trim();
        var name = String(cell(row, 2)).trim();
        var marks = {};

        EXAMS.forEach(function (ex) {
          var isCommerceStream = (modeLabel === "Applied Math" || modeLabel === "CS" || modeLabel === "A.Math");
          var isFpePart = isClass12 && !isCommerceStream && (ex.indexOf("CU 2 - ") === 0);
          var base = isFpePart ? FPE_BLOCK_START[ex]
            : ((isClass12 && isCommerceStream && COMMERCE_CU2_BLOCK_G12[ex] != null) ? COMMERCE_CU2_BLOCK_G12[ex] : activeBlock[ex]);
          var rm = {};
          var sumSubject = 0;
          var sumNonPE = 0;
          var hasSubjectMark = false;

          if (isFpePart) {
            var rollUpper = roll.toUpperCase();
            var fpeRow = fpeByRoll[rollUpper];
            subjects.forEach(function (s) {
              var fpeOff = getFpeSubjectOffset(s);
              var rawCell = (fpeRow && base != null && fpeOff >= 0) ? cell(fpeRow, base + fpeOff) : null;
              var isAB = String(rawCell || "").trim().toLowerCase() === "ab";
              var rawTrimmed = (rawCell == null) ? "" : String(rawCell).trim();
              var isEmpty = !isAB && (rawTrimmed === "" || rawTrimmed === "-" || rawCell == null);
              if (isAB) {
                rm[s] = "AB";
              } else if (isEmpty) {
                rm[s] = "";
              } else {
                var v = num(rawCell);
                if (v == null) { rm[s] = ""; return; }
                rm[s] = v;
                dist[ex][s].push(v);
                hasSubjectMark = true;
                sumSubject += v;
                if (!isPhysicalEducation(s)) sumNonPE += v;
              }
            });
            rm.Total500 = sumNonPE;
            rm.Total = sumNonPE > 0 ? sumNonPE : sumSubject;
          } else {
            subjects.forEach(function (s, i) {
              var colOffset = i;
              if (isClass12) {
                if (i < 5) {
                  colOffset = i;
                } else if (i === 5) {
                  // 6th subject is PED / PE
                  if (modeLabel === "Bio - Maths" && (ex === "CU 1" || ex === "TE 2")) {
                    colOffset = 5;
                  } else {
                    colOffset = 6;
                  }
                }
              } else if (isClass10) {
                var g10Order = ["ENG", "TAM", "MAT", "SCI", "SOC", "AI"];
                var g10RotMap = {
                  "CU 1": 0,
                  "TE 1": 1,
                  "CU 2 - I Full": 2,
                  "CU 2": 2,
                  "CU 2 - II Full": 3,
                  "TE 2": 0,
                  "CU 2 - III Full": 4,
                  "CU 2 - IV Full": 5
                };
                var targetCode = toCanonical(s);
                var g10Idx = g10Order.indexOf(targetCode);
                var g10Rot = g10RotMap[ex] != null ? g10RotMap[ex] : 0;
                if (g10Idx >= 0) {
                  colOffset = (g10Idx - g10Rot + 6) % 6;
                }
              }
              var rawCell = (base != null) ? cell(row, base + colOffset) : null;
              var isAB = String(rawCell || "").trim().toLowerCase() === "ab";
              var rawTrimmed = (rawCell == null) ? "" : String(rawCell).trim();
              var isEmpty = !isAB && (rawTrimmed === "" || rawTrimmed === "-");

              if (isAB) {
                rm[s] = "AB";
              } else if (isEmpty) {
                rm[s] = "";
              } else {
                var v = num(rawCell);
                if (v == null) { rm[s] = ""; return; }
                rm[s] = v;
                dist[ex][s].push(v);
                hasSubjectMark = true;
                sumSubject += v;
                if (!isPhysicalEducation(s)) {
                  sumNonPE += v;
                }
              }
            });

            if (isClass12 && base != null) {
              var t500Offset = (modeLabel === "Bio - Maths" && (ex === "CU 1" || ex === "TE 2")) ? 6 : 5;
              var t500Val = num(cell(row, base + t500Offset));
              rm.Total500 = t500Val != null ? t500Val : sumNonPE;
            }

            var isTE = (ex === "TE 1" || ex === "TE 2");
            var hasPE = subjects.some(function (subj) { return isPhysicalEducation(subj); });
            var totOffset = isClass12 || isClass11 ? 7 : 6;
            var tot = (base != null) ? num(cell(row, base + totOffset)) : null;
            if (isClass12 && isTE && hasPE) {
              tot = sumNonPE;
            } else if (isClass11 && tot == null && hasSubjectMark) {
              tot = sumSubject;
            } else if ((tot == null || tot === 0) && hasSubjectMark) {
              tot = sumSubject;
            }
            rm.Total = tot == null ? 0 : tot;
          }

          marks[ex] = rm;
          if (rm.Total != null && rm.Total > 0) distTotal[ex].push(rm.Total);

          // Populate peStudents total if not set from sheet
          if (peStudents[roll]) {
            if (!peStudents[roll].exams[ex]) peStudents[roll].exams[ex] = {};
            if (rm.Total > 0 || !peStudents[roll].exams[ex].total) {
              peStudents[roll].exams[ex].total = rm.Total;
              peClass[ex].push(rm.Total);
            }
          }
        });

        // Add CU 2 alias pointing to CU 2 - I Full
        marks["CU 2"] = marks["CU 2 - I Full"] || marks["CU 1"];

        students[roll] = { rollNo: roll, sNo: num(cell(row, 0)), name: name, marks: marks, rowIdx: row.rowIndex };
        addIndex(roll, modeLabel);
      });

      var conducted = {}, classStats = {};
      EXAMS.forEach(function (ex) {
        var mxtot = distTotal[ex].reduce(function (a, b) { return Math.max(a, b); }, 0);
        conducted[ex] = mxtot > 0;
        var perSub = {};
        subjects.forEach(function (s) {
          var vals = dist[ex][s];
          if (vals.length) {
            var sum = vals.reduce(function (a, b) { return a + b; }, 0);
            perSub[s] = { max: Math.max.apply(null, vals), min: Math.min.apply(null, vals),
              avg: Math.round(sum / vals.length * 10) / 10, present: vals.length };
          } else perSub[s] = null;
        });
        var totStat = distTotal[ex].length
          ? { max: Math.max.apply(null, distTotal[ex]), present: distTotal[ex].length } : null;
        classStats[ex] = { subjects: perSub, total: totStat };
      });
      conducted["CU 2"] = conducted["CU 2 - I Full"] || false;

      Object.keys(students).forEach(function (roll) {
        var st = students[roll];
        st.percentile = {};
        EXAMS.forEach(function (ex) {
          if (!conducted[ex]) return;
          var pex = {};
          subjects.forEach(function (s) {
            var mk = st.marks[ex][s];
            pex[s] = (mk != null) ? midrankPct(dist[ex][s], mk) : null;
          });
          var tot = st.marks[ex].Total;
          pex.Total = (tot != null) ? midrankPct(distTotal[ex], tot) : null;
          st.percentile[ex] = pex;
        });
        var pe = peStudents[roll];
        if (pe) {
          st.overall = {};
          EXAMS.forEach(function (ex) {
            st.overall[ex] = pe.exams[ex];
          });
          st.overall["CU 2"] = pe.exams["CU 2 - I Full"] || pe.exams["CU 1"];
        } else {
          st.overall = null;
        }
      });

      var subjectFull = {}; subjects.forEach(function (s) { subjectFull[s] = getSubjectFullName(s); });
      modes[modeLabel] = { type: "group", label: modeLabel, subjects: subjects, subjectFull: subjectFull,
        exams: EXAMS, conducted: conducted, classSize: srows.length,
        classStats: classStats, students: students };
    });

    // Recompute ranks and topper status across all exams after group tabs and FPE are parsed
    EXAMS.forEach(function (exn) {
      Object.keys(domainGroups).forEach(function (dom) {
        var arr = domainGroups[dom].filter(function (st) {
          return st.exams[exn] && st.exams[exn].total > 0;
        });
        arr.sort(function(a, b) { return b.exams[exn].total - a.exams[exn].total; });
        var prevTot = -1, prevRk = 1;
        arr.forEach(function(st, i) {
          var tot = st.exams[exn].total;
          if (tot !== prevTot) {
            prevRk = i + 1;
            prevTot = tot;
          }
          st.exams[exn].domainRank = prevRk;
          st.exams[exn].domainSize = domainGroups[dom].length;
        });
      });

      var allStudents = Object.keys(peStudents).map(function(r) { return peStudents[r]; });
      var validStudents = allStudents.filter(function (st) {
        return st.exams[exn] && st.exams[exn].total > 0;
      });
      validStudents.sort(function (a, b) { return b.exams[exn].total - a.exams[exn].total; });
      var sPrevTot = -1, sPrevRk = 1;
      validStudents.forEach(function (st, i) {
        var tot = st.exams[exn].total;
        if (tot !== sPrevTot) {
          sPrevRk = i + 1;
          sPrevTot = tot;
        }
        st.exams[exn].rank = sPrevRk;
      });

      var mx = validStudents.length > 0 ? validStudents[0].exams[exn].total : 0;
      peConducted[exn] = mx > 0;
      peTopper[exn] = mx > 0 ? { total: mx } : null;
    });

    // ---- Mentor Report tab: roll → per-exam Google Drive links ----
    var mentorLinks = {};
    var mentorRows = sheets["Mentor Report"] || [];
    mentorRows.forEach(function (row) {
      var roll = String(cell(row, 1)).trim();
      if (roll) {
        var links = {};
        EXAMS.forEach(function(ex, i) {
          var link = String(cell(row, 3 + i)).trim();
          if (link && /^https?:\/\//.test(link)) {
            links[ex] = link;
          }
        });
        mentorLinks[roll.toUpperCase()] = { links: links, rowIdx: row.rowIndex };
      }
    });

    return {
      meta: { source: "Google Sheets (live)", academicYear: "2026 - 2027", maxPerSubject: 100,
        note: "Only CU 1 has been conducted; TE 1 / TE 2 are pending." },
      modeOrder: ["PE - Analysis", "Bio - Maths", "Bio - CS", "Maths - CS", "Applied Math", "CS"],
      modes: modes, rollIndex: rollIndex, mentorLinks: mentorLinks
    };
  }

  // ---- fetch all tabs and build; resolves {data, live, when} ----
  var FETCH_TIMEOUT = 15000; // 15 seconds before falling back to offline snapshot

  function fetchWithTimeout(url, opts, ms) {
    if (typeof AbortController !== "undefined") {
      var ctrl = new AbortController();
      opts = opts || {};
      opts.signal = ctrl.signal;
      var timer = setTimeout(function () { ctrl.abort(); }, ms);
      return fetch(url, opts).then(function (r) {
        clearTimeout(timer); return r;
      }).catch(function (e) {
        clearTimeout(timer); throw e;
      });
    }
    return fetch(url, opts);
  }

  function loadLive(grade) {
    var tabs = getGradeTabs(grade);
    return Promise.all(tabs.map(function (t) {
      return fetchWithTimeout(tabUrl(t, grade), { credentials: "omit" }, FETCH_TIMEOUT).then(function (r) {
        if (!r.ok) throw new Error(t + " HTTP " + r.status);
        return r.text();
      }).then(function (txt) {
        if (/^\s*</.test(txt)) throw new Error(t + ": not CSV (access denied?)");
        return [t, parseCSV(txt)];
      });
    })).then(function (pairs) {
      var sheets = {};
      pairs.forEach(function (p) { sheets[p[0]] = p[1]; });
      return { data: buildData(sheets, grade), live: true, when: new Date() };
    });
  }

  function loadReportData(grade) {
    return loadLive(grade).catch(function (err) {
      if (root.REPORT_DATA) {
        return { data: root.REPORT_DATA, live: false, when: null, error: err.message };
      }
      throw err;
    });
  }

  root.ReportSource = { loadReportData: loadReportData, buildData: buildData, parseCSV: parseCSV };

  // Node test harness support
  if (typeof module !== "undefined" && module.exports) {
    module.exports = root.ReportSource;
    module.exports._internal = { getGradeTabs: getGradeTabs, tabUrl: tabUrl };
  }
})(typeof window !== "undefined" ? window : globalThis);

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');
const { jsPDF } = require('../public/vendor/jspdf.umd.min.js');
const pdfjs = require('../public/vendor/pdf.min.js');

pdfjs.GlobalWorkerOptions.workerSrc = path.join(__dirname, '..', 'public', 'vendor', 'pdf.worker.min.js');

const html = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
const source = fs.readFileSync(path.join(__dirname, '..', 'public', 'app.js'), 'utf8');
const exams = ['CU 1', 'TE 1', 'CU 2 - I Full', 'CU 2 - II Full', 'CU 2 - III Full', 'CU 2 - IV Full', 'TE 2'];

test('individual report PDFs preserve 10, zero, absent and blank marks in all grades and portions', async (t) => {
  const dom = new JSDOM(html, { url: 'https://example.test/', runScripts: 'outside-only' });
  t.after(() => dom.window.close());
  dom.window.jspdf = { jsPDF };
  const instrumented = source.replace(/\bload\(false\);\s*\}\)\(\);\s*$/, `var originalSavePdf = savePdf;\nwindow.__testApi = {
    setData(data, grade) { DATA = data; currentStudentGrade = grade; },
    setPdfSink(sink) { savePdf = sink; },
    callDefaultSavePdf(doc, filename) { originalSavePdf(doc, filename); },
    buildExamPDF
  };\n})();`);
  assert.notEqual(instrumented, source);
  dom.window.eval(instrumented);

  let pdfBuffer;
  dom.window.__testApi.setPdfSink(doc => { pdfBuffer = Buffer.from(doc.output('arraybuffer')); });

  let savedName;
  dom.window.__testApi.callDefaultSavePdf({
    save(name) { savedName = name; },
    output() { throw new Error('Data URI path should not be used'); },
  }, 'example.pdf');
  assert.equal(savedName, 'example.pdf');

  for (const [grade, subjects] of [
    ['10', ['ENG', 'TAM', 'MAT', 'SCI', 'SOC', 'AI']],
    ['11', ['PHY', 'CHE', 'MAT', 'BIO', 'ENG', 'TAM', 'PED']],
    ['12', ['PHY', 'CHE', 'MAT', 'BIO', 'ENG', 'PED']],
  ]) {
    for (const exam of exams) {
      const marks = Object.fromEntries(subjects.map((subject, index) => [subject, [10, 0, 'AB', '', 75, 80, 70][index]]));
      const classStats = { [exam]: { subjects: Object.fromEntries(subjects.map(subject => [subject, { max: 90 }])), total: { max: 500 } } };
      const mode = { label: `Grade ${grade}`, subjects, subjectFull: {}, classStats };
      const student = { name: 'Example Student', rollNo: `26H${grade}01`, marks: { [exam]: marks }, overall: null };
      dom.window.__testApi.setData({ meta: { academicYear: '2026 - 2027' }, modes: { 'PE - Analysis': { classSize: 31 } } }, grade);
      pdfBuffer = undefined;
      dom.window.__testApi.buildExamPDF(mode, student, exam, 35);
      assert.ok(pdfBuffer?.length > 1000, `${grade} ${exam} generated a PDF`);
      const pdf = await pdfjs.getDocument({ data: new Uint8Array(pdfBuffer), disableFontFace: true, useSystemFonts: true }).promise;
      const content = await (await pdf.getPage(1)).getTextContent();
      const tokens = content.items.map(item => item.str.trim()).filter(Boolean);
      const markRows = subjects.map(subject => {
        const idx = tokens.findIndex(token => token.endsWith(`(${subject})`));
        assert.ok(idx >= 0, `${grade} ${exam} includes ${subject}`);
        return tokens.slice(idx, idx + 4);
      });
      assert.match(markRows[0][1], /^10(?: \(Fail\))?$/);
      assert.match(markRows[1][1], /^0(?: \(Fail\))?$/);
      assert.equal(markRows[2][1], 'AB');
      assert.equal(markRows[3][1], '-');
      assert.equal(markRows[3][3], '-');
    }
  }
});

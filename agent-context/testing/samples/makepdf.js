// Minimal 2-page text PDF with correct xref offsets.
const fs = require('fs');
function esc(s){ return s.replace(/[\\()]/g, c => '\\'+c); }
const page1Lines = [
  "The archivist numbered every raindrop that struck the skylight.",
  "By autumn the notebooks filled two rooms and part of a stairwell.",
];
const page2Lines = [
  "Auditors arrived in November and asked what the numbers were for.",
  "She said the rain had never once repeated itself. They left quietly.",
];
function contentStream(lines){
  let s = "BT /F1 12 Tf 72 720 Td 16 TL\n";
  for (const ln of lines) s += `(${esc(ln)}) Tj T*\n`;
  s += "ET";
  return s;
}
const objs = [];
objs[1] = "<< /Type /Catalog /Pages 2 0 R >>";
objs[2] = "<< /Type /Pages /Kids [3 0 R 5 0 R] /Count 2 >>";
objs[3] = "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 7 0 R >> >> /Contents 4 0 R >>";
const c1 = contentStream(page1Lines);
objs[4] = `<< /Length ${c1.length} >>\nstream\n${c1}\nendstream`;
objs[5] = "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 7 0 R >> >> /Contents 6 0 R >>";
const c2 = contentStream(page2Lines);
objs[6] = `<< /Length ${c2.length} >>\nstream\n${c2}\nendstream`;
objs[7] = "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>";
let out = "%PDF-1.4\n%\xE2\xE3\xCF\xD3\n";
const offsets = [];
for (let i = 1; i < objs.length; i++) {
  offsets[i] = Buffer.byteLength(out, 'latin1');
  out += `${i} 0 obj\n${objs[i]}\nendobj\n`;
}
const xref = Buffer.byteLength(out, 'latin1');
out += `xref\n0 ${objs.length}\n0000000000 65535 f \n`;
for (let i = 1; i < objs.length; i++) out += String(offsets[i]).padStart(10,'0') + " 00000 n \n";
out += `trailer\n<< /Size ${objs.length} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
fs.writeFileSync('sample.pdf', Buffer.from(out, 'latin1'));
console.log('wrote sample.pdf', Buffer.byteLength(out,'latin1'), 'bytes');

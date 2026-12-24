import assert from "node:assert/strict";
import { test } from "node:test";
import { strFromU8, unzipSync } from "fflate";
import { buildXlsx } from "../src/xlsx.ts";

const sheet = (bytes: Uint8Array) =>
  strFromU8(unzipSync(bytes)["xl/worksheets/sheet1.xml"]!);

test("Excel ghi giờ Việt Nam, số và chữ đúng kiểu ô", () => {
  const xml = sheet(
    buildXlsx(["Thời điểm", "Điểm", "Tên"], [[new Date("2026-12-23T17:00:00Z"), 0.87, "Thu Hà"], [null, null, ""]]),
  );
  // 00:00 ngày 24/12/2026 giờ Việt Nam.
  assert.match(xml, /<c r="A2" s="2"><v>46380<\/v><\/c>/);
  assert.match(xml, /<c r="B2"><v>0.87<\/v><\/c>/);
  assert.match(xml, /<c r="C2" t="inlineStr"><is><t xml:space="preserve">Thu Hà<\/t><\/is><\/c>/);
  assert.match(xml, /<row r="3"><\/row>/);
});

test("Tên có ký tự XML, ký tự điều khiển hoặc dấu bằng vẫn là chữ", () => {
  const xml = sheet(buildXlsx(["Tên"], [["=1+1 <a> & \u0001b"]]));
  assert.match(xml, /t="inlineStr"><is><t xml:space="preserve">=1\+1 &lt;a&gt; &amp; b<\/t>/);
  assert.doesNotMatch(xml, /<f>/);
});

import assert from "node:assert/strict";
import net from "node:net";
import { describe, it } from "node:test";
import { buildBillSlip, buildDayReport, buildKotSlip, buildTestSlip, columnsFor } from "./escpos.js";
import { printerErrorMessage, sendToPrinter } from "./send.js";

describe("test slip", () => {
  it("uses 46 columns for 78 mm paper and 32 for 58 mm", () => {
    assert.equal(columnsFor(78), 46);
    assert.equal(columnsFor(58), 32);
  });

  it("centers the kitchen ticket and leaves space on the left", () => {
    const slip = buildKotSlip({
      hotelName: "Palm Court",
      tableName: "2",
      paperWidth: 78,
      now: new Date("2026-11-25T10:00:00Z"),
      lines: [{ qty: 2, name: "Roti", note: "less spicy" }],
    });
    const text = slip.toString("ascii");
    assert.ok(slip.includes(Buffer.from([0x1b, 0x61, 0x01])));
    assert.equal(slip.includes(Buffer.from([0x1b, 0x61, 0x00])), false);
    assert.ok(slip.includes(Buffer.from([0x1d, 0x4c, 36, 0x00])));
    assert.match(text, /KITCHEN/);
    assert.match(text, /2  Roti/);
    assert.match(text, /less spicy/);
  });

  it("prints the GST total, then the discount, then the net amount", () => {
    const slip = buildBillSlip({
      hotelName: "Palm Court",
      billNo: 12,
      tableName: "2",
      paperWidth: 78,
      now: new Date("2026-11-25T10:00:00Z"),
      lines: [{ qty: 1, name: "Meals", pricePaise: 18000 }],
      subtotalPaise: 18000,
      discountPaise: 1000,
      gstPercent: 5,
      taxablePaise: 18000,
      cgstPaise: 450,
      sgstPaise: 450,
      totalPaise: 17900,
      payment: "upi",
    });
    const text = slip.toString("ascii");
    const total = text.indexOf("Total");
    const cgst = text.indexOf("CGST");
    const again = text.indexOf("Total", total + 1);
    const discount = text.indexOf("Discount");
    const net = text.indexOf("Net Amount");
    assert.ok(total >= 0 && cgst > total && again > cgst && discount > again && net > discount);
    assert.match(text, /180\.00/);
    assert.match(text, /189\.00/);
    assert.match(text, /10\.00/);
    assert.match(text, /179\.00/);
    assert.match(text, /GPay/);
    assert.equal(text.includes("Net Total"), false);
  });

  it("prints the same dish once with the total quantity", () => {
    const slip = buildBillSlip({
      hotelName: "Palm Court",
      billNo: 3,
      tableName: "2",
      paperWidth: 78,
      now: new Date("2026-11-25T10:00:00Z"),
      lines: [
        { qty: 1, name: "Chicken Biryani", pricePaise: 18000 },
        { qty: 1, name: "Chicken Biryani", pricePaise: 18000 },
        { qty: 2, name: "Chicken Biryani", pricePaise: 18000 },
      ],
      subtotalPaise: 72000,
      discountPaise: 0,
      gstPercent: 5,
      taxablePaise: 72000,
      cgstPaise: 1800,
      sgstPaise: 1800,
      totalPaise: 75600,
      payment: "cash",
    });
    const text = slip.toString("ascii");
    assert.equal(text.split("Chicken Biryani").length - 1, 1);
    assert.match(text, /720\.00/);
  });

  it("includes the hotel name, the printer, and a cut", () => {
    const slip = buildTestSlip({
      hotelName: "Palm Court",
      printerLabel: "Kitchen",
      paperWidth: 78,
      now: new Date("2026-11-23T11:28:00Z"),
    });
    const text = slip.toString("ascii");
    assert.match(text, /Palm Court/);
    assert.match(text, /Kitchen/);
    assert.match(text, /Printer test/);
    assert.ok(slip.includes(Buffer.from([0x1d, 0x56, 0x42, 0x00])));
  });

  it("prints the day report with the tally", () => {
    const slip = buildDayReport({
      hotelName: "Palm Court",
      paperWidth: 78,
      now: new Date("2026-11-25T10:00:00Z"),
      openingCashPaise: 50000,
      openingUpiPaise: 2000,
      salesPaise: 36000,
      salesCashPaise: 16000,
      salesUpiPaise: 20000,
      expensePaise: 4000,
      expenseCashPaise: 4000,
      expenseUpiPaise: 0,
      closingCashPaise: 82000,
      closingUpiPaise: 2000,
      cardPaise: 0,
      presentCount: 1,
      staffCount: 2,
    });
    const text = slip.toString("ascii");
    assert.match(text, /DAY REPORT/);
    assert.match(text, /Opening balance/);
    assert.match(text, /Total business/);
    assert.match(text, /Expenses/);
    assert.match(text, /Closing balance/);
    assert.match(text, /TALLIED/);
    assert.match(text, /360\.00/);
    assert.ok(slip.includes(Buffer.from([0x1d, 0x56, 0x42, 0x00])));
  });
});

describe("printer connection", () => {
  it("sends the slip to an open port", async () => {
    const received: Buffer[] = [];
    const server = net.createServer((socket) => {
      socket.on("data", (chunk) => received.push(chunk));
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("No port");

    const slip = buildTestSlip({
      hotelName: "Palm Court",
      printerLabel: "Cashier",
      paperWidth: 78,
      now: new Date("2026-11-23T11:28:00Z"),
    });
    await sendToPrinter("127.0.0.1", address.port, slip);
    await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));

    const body = Buffer.concat(received);
    assert.ok(body.includes(Buffer.from("Palm Court")));
    assert.ok(body.includes(Buffer.from("Cashier")));
  });

  it("explains a refused connection", async () => {
    const port = await closedPort();
    await assert.rejects(sendToPrinter("127.0.0.1", port, Buffer.from("x")));
    const error = await sendToPrinter("127.0.0.1", port, Buffer.from("x")).then(
      () => null,
      (caught: unknown) => caught,
    );
    assert.match(printerErrorMessage("127.0.0.1", port, error), /Nothing is accepting prints/);
  });
});

function closedPort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (!address || typeof address === "string") {
        reject(new Error("No port"));
        return;
      }
      const { port } = address;
      server.close(() => resolve(port));
    });
  });
}

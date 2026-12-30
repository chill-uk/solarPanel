// Run from the repository root: node tests/hourly-rrd-recovery.test.js
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const data = {}, writes = [], requests = [];
let failWrite = null, failReadback = null;
function XHR() {}
XHR.prototype.open = function(method, url) { this.url = url; };
XHR.prototype.send = function() {
    const url = new URL(this.url);
    const action = url.searchParams.get("action");
    requests.push(action);
    assert.equal(url.searchParams.get("loggerName"), "elec_solar_quantity");
    assert.equal(url.searchParams.get("rra"), "5yrhours");
    this.status = 200;
    if (action === "setRrdData") {
        const sample = JSON.parse(url.searchParams.get("samples"));
        const [key, value] = Object.entries(sample)[0];
        writes.push([Number(key), value]);
        if (Number(key) === failWrite) this.status = 500;
        else data[key] = value;
        this.responseText = '{"result":"ok"}';
    } else {
        const target = Number(url.searchParams.get("from")) + 60;
        this.responseText = target + "," +
            (target === failReadback || data[target] === undefined ? "NaN" : data[target]) + "\n";
    }
    this.readyState = 4;
    this.onreadystatechange();
};
const ctx = vm.createContext({XMLHttpRequest: XHR, console: {log: () => {}}});
vm.runInContext(fs.readFileSync("SolarGeneralProc.js", "utf8"), ctx);
const H = 1798628400;
const poll = (minute, value) => ctx.push5yrhoursData((H + minute * 60) * 1000, value);
// No fabricated current-hour history on initial sample.
poll(50, 100);
assert.deepEqual(writes.slice(-1), [[H+3600,100]]);
poll(55, 121);
assert.equal(data[H+3600],121);
// Native RRD clears the future bin on rollover. The 00-04 poll is missed.
delete data[H+3600];
poll(8+60, 130);
assert.deepEqual(writes.slice(-2), [[H+7200,130],[H+3600,121]]);
assert.equal(data[H+3600],121);
assert.equal(ctx.hourlyPending.length,0);
// Subsequent polls refresh the future bin, not the completed one.
poll(73,132);
assert.deepEqual(writes.slice(-1),[[H+7200,132]]);
assert.equal(data[H+3600],121);
// A failed recovery remains pending and is retried in a later poll.
delete data[H+7200];
failWrite = H+7200;
poll(125,150);
assert.equal(ctx.hourlyPending.length,1);
assert.equal(data[H+7200],undefined);
failWrite = null;
failReadback = H+7200;
poll(130,152);
assert.equal(ctx.hourlyPending.length,1);
failReadback = null;
poll(135,154);
assert.equal(data[H+7200],132);
assert.equal(ctx.hourlyPending.length,0);
// Multi-hour gap: don't fill hours that were never observed.
poll(310,200);
assert.deepEqual(writes.slice(-2),[[H+21600,200],[H+10800,154]]);
assert.equal(data[H+14400],undefined);
assert.equal(data[H+18000],undefined);
// Bad samples and regressed time do not write.
const count = writes.length;
poll(315,NaN); poll(315,-1); poll(300,190);
assert.equal(writes.length,count);
assert.equal(ctx.hourlySamplePresent("100,NaN\n200,121\n",200,121),true);
assert.equal(ctx.hourlySamplePresent("200,NaN\n",200,121),false);
assert.equal(ctx.hourlySamplePresent("200,122\n",200,121),false);
console.log("Hourly rollover, missing window, verified retry and gap tests passed");

const config = JSON.parse('{"a":1}');
eval('1 + 1');
const add = new Function('a', 'b', 'return a + b');
setTimeout(() => console.log(config), 100);
function tick() {}
setInterval(tick, 1000);
const handler = () => {};
setTimeout(handler, 10);
module.exports = { add };

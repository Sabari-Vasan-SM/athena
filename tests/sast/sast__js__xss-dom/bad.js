function showGreeting() {
  const name = decodeURIComponent(location.hash.slice(1));
  document.getElementById('greeting').innerHTML = 'Hello ' + name; // ruleid: URL fragment via local
}

function renderMessage(el, message) {
  el.innerHTML = `<p class="msg">${message.text}</p>`; // ruleid: unknown origin (Potential)
}

function log(entry) {
  document.body.insertAdjacentHTML('beforeend', '<li>' + entry + '</li>'); // ruleid: insertAdjacentHTML
  document.write(location.search); // ruleid: document.write with search
}

module.exports = { showGreeting, renderMessage, log };

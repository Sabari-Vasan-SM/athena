const escapeHtml = (s) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

function showGreeting() {
  const name = decodeURIComponent(location.hash.slice(1));
  document.getElementById('greeting').textContent = 'Hello ' + name;
  document.getElementById('list').innerHTML = '';
  document.getElementById('safe').innerHTML = `<b>${escapeHtml(name)}</b>`;
  const tpl = '<ul><li>One</li></ul>';
  document.getElementById('menu').innerHTML = tpl;
  document.body.insertAdjacentHTML('beforeend', '<hr/>');
}

module.exports = { showGreeting };

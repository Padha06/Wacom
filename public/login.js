(function () {
  var form = document.getElementById('loginForm');
  var error = document.getElementById('loginError');
  var info = document.getElementById('loginInfo');
  var button = document.getElementById('loginBtn');
  try { localStorage.removeItem('ws_token'); } catch (_) {}
  form.addEventListener('submit', async function (event) {
    event.preventDefault();
    if (!form.reportValidity()) return;
    button.disabled = true;
    button.classList.add('loading');
    error.classList.add('hidden');
    info.classList.add('hidden');
    try {
      var response = await fetch('/api/login', {
        method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: document.getElementById('username').value.trim(), stationCode: document.getElementById('stationCode').value.trim() })
      });
      var data = await response.json();
      if (!response.ok) throw new Error(data.error || 'Unable to sign in. Check your user ID and station.');
      if (!data.station || !/^[A-Z0-9_-]+$/.test(data.station)) throw new Error('No station was assigned. Contact your administrator.');
      info.textContent = 'Station verified. Opening your workspace…';
      info.classList.remove('hidden');
      window.location.replace('/s/' + encodeURIComponent(data.station));
    } catch (problem) {
      error.textContent = problem.message || 'Unable to reach the signing portal. Please try again.';
      error.classList.remove('hidden');
      button.disabled = false;
      button.classList.remove('loading');
    }
  });
})();

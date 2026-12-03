// The session is held in an HttpOnly cookie. URLs contain routing information only.
var STATION = (window.location.pathname.match(/^\/[sm]\/([A-Za-z0-9_-]+)/i) || [,''])[1].toUpperCase();
try { localStorage.removeItem('ws_token'); } catch (_) {}
if (window.location.search) history.replaceState(null, '', window.location.pathname);
function apiUrl(path) {
  return path + (path.includes('?') ? '&' : '?') + 'station=' + encodeURIComponent(STATION);
}
async function stationFetch(url, options) {
  var response = await fetch(url, Object.assign({ credentials: 'same-origin', cache: 'no-store' }, options));
  if (response.status === 401 || response.status === 403) {
    window.location.replace('/');
    throw new Error('Please sign in to your assigned station.');
  }
  return response;
}
document.getElementById('btnLogout').addEventListener('click', async function () {
  try {
    var response = await fetch(apiUrl('/api/logout'), { method: 'POST', credentials: 'same-origin' });
    if (!response.ok) throw new Error('Sign out failed. Please try again.');
    window.location.replace('/');
  } catch (error) { this.textContent = 'Retry sign out'; }
});
document.getElementById('btnFullscreen').addEventListener('click', function () {
  if (!document.fullscreenElement) document.documentElement.requestFullscreen().catch(function () {});
  else if (document.exitFullscreen) document.exitFullscreen();
});

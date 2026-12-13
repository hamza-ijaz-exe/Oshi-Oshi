'use strict';
const params = new URLSearchParams(location.search);
document.getElementById('reason').textContent = params.get('reason') || 'Cannot reach the game server.';

const button = document.getElementById('retry');
button.addEventListener('click', async () => {
  button.classList.add('busy');
  button.disabled = true;
  try {
    if (window.oshiShell?.retry) await window.oshiShell.retry();
    else location.reload();
  } catch (_) {
    location.reload();
  }
});

// Auto-retry so a short server restart never needs a manual click.
let attempts = 0;
const auto = setInterval(async () => {
  attempts += 1;
  document.getElementById('hint').textContent = `AUTO-RETRYING… ATTEMPT ${attempts}`;
  try {
    if (window.oshiShell?.retry) await window.oshiShell.retry();
  } catch (_) { /* keep trying */ }
  if (attempts >= 6) {
    clearInterval(auto);
    document.getElementById('hint').textContent = 'AUTO-RETRY STOPPED — USE THE BUTTON';
  }
}, 8000);

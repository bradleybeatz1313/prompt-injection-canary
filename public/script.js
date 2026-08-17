const receipt = document.querySelector('#receipt');
fetch('/api/observe', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ page: window.location.pathname }), credentials: 'omit', keepalive: true })
  .then((response) => { if (!response.ok) throw new Error('rejected'); receipt.textContent = 'Visit recorded · masked network only'; receipt.dataset.state = 'ok'; })
  .catch(() => { receipt.textContent = 'Visit was not recorded'; receipt.dataset.state = 'error'; });
const form = document.getElementById('forgotForm');
const errorBox = document.getElementById('error');
const doneBox = document.getElementById('done');
const submit = document.getElementById('submit');

const showError = (msg) => {
  errorBox.textContent = msg;
  errorBox.classList.add('show');
};

form.addEventListener('submit', async (event) => {
  event.preventDefault();
  errorBox.classList.remove('show');
  const password = document.getElementById('password').value;
  if (password !== document.getElementById('password2').value) return showError('The two passwords are different.');
  submit.disabled = true;
  submit.textContent = 'Sending…';
  try {
    const res = await fetch('/api/forgot-password', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'same-origin',
      body: JSON.stringify({ identifier: document.getElementById('identifier').value.trim(), password }),
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(body.error || 'Could not send the request.');
    form.hidden = true;
    doneBox.hidden = false;
    doneBox.textContent = body.message || 'Your request was sent to management.';
  } catch (err) {
    showError(err.message || 'Could not send the request.');
    submit.disabled = false;
    submit.textContent = 'Ask management to approve';
  }
});

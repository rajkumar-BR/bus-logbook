const form = document.getElementById('loginForm');
const errorBox = document.getElementById('error');

const showError = (msg) => {
  errorBox.textContent = msg;
  errorBox.classList.add('show');
};

form.addEventListener('submit', async (event) => {
  event.preventDefault();
  const identifier = document.getElementById('identifier').value.trim();
  const password = document.getElementById('password').value;
  try {
    const res = await fetch('/api/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ identifier, password }),
      credentials: 'same-origin',
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(body.error || 'Login failed');
    }
    window.location.href = '/';
  } catch (err) {
    showError(err.message || 'Login failed');
  }
});

// Show the signup link only when this server offers signup.
fetch('/api/public-config').then((r) => r.json()).then((config) => {
  document.getElementById('signupLine').hidden = !config.signup;
}).catch(() => {});

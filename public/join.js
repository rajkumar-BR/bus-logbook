const form = document.getElementById('joinForm');
const errorBox = document.getElementById('error');
const doneBox = document.getElementById('done');
const submit = document.getElementById('submit');
const role = document.getElementById('role');
const roleNote = document.getElementById('roleNote');

const NOTES = {
  staff: 'Admin staff can log in as soon as the account is made.',
  driver: 'A manager must approve a driver account, and link it to your bus, before you can log in.',
  security: 'A manager must approve a security account before you can log in.',
  staff_in_charge: 'A manager must approve a staff in charge account before you can log in.',
  management: 'A manager must approve a new management account before you can log in.',
};
role.addEventListener('change', () => { roleNote.textContent = NOTES[role.value]; });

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
  submit.textContent = 'Creating…';
  try {
    const res = await fetch('/api/join', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'same-origin',
      body: JSON.stringify({
        code: document.getElementById('code').value,
        name: document.getElementById('name').value,
        role: role.value,
        phone: document.getElementById('phone').value,
        email: document.getElementById('email').value.trim(),
        password,
      }),
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(body.error || 'Could not create the account.');
    if (body.approved) {
      window.location.href = '/'; // staff are logged in already
      return;
    }
    form.hidden = true;
    doneBox.hidden = false;
    doneBox.textContent = 'Your account was created. A manager needs to approve it before you can log in. Once it is approved, log in with your phone number or email and your password.';
  } catch (err) {
    showError(err.message || 'Could not create the account.');
    submit.disabled = false;
    submit.textContent = 'Create account';
  }
});

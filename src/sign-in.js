import { signIn } from './sync.js';

const form = document.getElementById('sign-in');
const error = document.getElementById('sign-in-error');
const username = document.getElementById('username');
const password = document.getElementById('password');
const submit = form.querySelector('button[type="submit"]');

function showError(message) {
  error.textContent = message;
  error.hidden = false;
}

form.addEventListener('submit', async (event) => {
  event.preventDefault();
  if (submit.disabled) return;
  submit.disabled = true;
  submit.textContent = '登录中…';
  error.hidden = true;
  try {
    const result = await signIn(username.value.trim(), password.value);
    if (result.ok) {
      window.location.replace('/' + window.location.hash);
      return;
    }
    if (result.status === 401) {
      showError('账号或密码不正确。');
      password.select();
    } else if (result.status === 429) {
      showError('尝试次数太多，请稍后再试。');
    } else {
      showError('暂时无法登录，请稍后重试。');
    }
  } catch {
    showError('连不上服务器，请检查网络后重试。');
  } finally {
    submit.disabled = false;
    submit.textContent = '登录';
  }
});

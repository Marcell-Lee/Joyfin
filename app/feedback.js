const form = document.querySelector('#feedback-form');
const message = document.querySelector('#feedback-message');
const contact = document.querySelector('#feedback-contact');
const count = document.querySelector('#feedback-count');
const status = document.querySelector('#feedback-status');
const submit = document.querySelector('#feedback-submit');

function updateCount() {
  count.textContent = String([...message.value].length);
}

function setStatus(text, error = false) {
  status.textContent = text;
  status.dataset.error = String(error);
}

async function submitFeedback(event) {
  event.preventDefault();
  const body = message.value.trim();
  if (!body) {
    setStatus('请先填写反馈内容。', true);
    message.focus();
    return;
  }
  submit.disabled = true;
  setStatus('正在保存…');
  try {
    const response = await fetch('/api/app-feedback', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ message: body, contact: contact.value }),
    });
    let payload = {};
    try {
      payload = await response.json();
    } catch {}
    if (!response.ok) throw new Error(payload.error || '反馈暂时无法保存，请重试。');
    form.reset();
    updateCount();
    setStatus('谢谢你的反馈。');
    message.focus();
  } catch (error) {
    setStatus(error.message || '反馈暂时无法保存，请重试。', true);
  } finally {
    submit.disabled = false;
  }
}

message.addEventListener('input', updateCount);
form.addEventListener('submit', submitFeedback);
updateCount();

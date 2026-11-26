"use strict";
document.getElementById("login-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const msg = document.getElementById("login-msg");
  const btn = document.getElementById("login-btn");
  btn.disabled = true;
  msg.textContent = "";
  try {
    const r = await fetch("/api/login", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ username: document.getElementById("username").value, password: document.getElementById("password").value }),
    });
    const body = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(body.error || `error ${r.status}`);
    location.replace("/");
  } catch (err) {
    msg.textContent = err.message;
    btn.disabled = false;
  }
});

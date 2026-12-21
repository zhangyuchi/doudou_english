const options = document.getElementById("passage-options");
const reader = document.getElementById("passage-reader");
const toggle = document.getElementById("passage-toggle");
const status = reader.querySelector('[role="status"]');
const speedButtons = [...reader.querySelectorAll("[data-speed]")];
const response = await fetch("./passages/passages.json");
if (!response.ok) throw new Error("短文清单加载失败");
const { version, passages } = await response.json();
if (version !== 1 || !Array.isArray(passages))
  throw new Error("短文清单格式错误");

// One media element keeps iPad playback routing and pitch-preserving slow speed.
const player = new Audio();
player.preload = "auto";
let selected;
let round = 0;
let timer;
let speed = 1;

function applySpeed() {
  player.preservesPitch = true;
  player.playbackRate = speed;
}

function stop(message = "已停止") {
  clearTimeout(timer);
  player.onended = null;
  player.onerror = null;
  player.pause();
  round = 0;
  toggle.textContent = "开始循环播放";
  status.textContent = message;
}

function play() {
  if (document.hidden) return stop();
  toggle.textContent = "停止";
  status.textContent = `正在循环播放 · 第 ${++round} 遍`;
  const current = round;
  player.onended = () => {
    if (round !== current) return;
    status.textContent = `第 ${round} 遍结束，2 秒后重播`;
    timer = setTimeout(play, 2000);
  };
  player.onerror = () => stop("播放失败，请检查网络后重试。");
  player.currentTime = 0;
  applySpeed();
  player.play().catch(() => {
    if (round === current) stop("播放失败，请再点一次开始。");
  });
}

toggle.onclick = () => {
  if (round) return stop();
  const session = navigator.audioSession;
  if (session) session.type = "playback";
  play();
};
document.addEventListener("visibilitychange", () => {
  if (document.hidden && round) stop();
});
window.addEventListener("pagehide", () => stop());

for (const button of speedButtons) {
  button.onclick = () => {
    speed = Number(button.dataset.speed);
    for (const other of speedButtons)
      other.setAttribute("aria-pressed", String(other === button));
    // Change speed in place: keep the passage, the round and the current position.
    applySpeed();
  };
}

options.replaceChildren();
if (!passages.length) options.textContent = "暂无短文。";
for (const passage of passages) {
  const button = document.createElement("button");
  button.type = "button";
  button.lang = "en";
  button.className = "secondary-button";
  button.textContent = passage.title;
  button.setAttribute("aria-pressed", "false");
  button.onclick = () => {
    if (selected === passage) return;
    stop(passage.audio ? "" : "这篇短文还没有录音。");
    selected = passage;
    if (passage.audio)
      player.src = new URL(passage.audio, document.baseURI).href;
    else player.removeAttribute("src");
    options
      .querySelector('[aria-pressed="true"]')
      ?.setAttribute("aria-pressed", "false");
    button.setAttribute("aria-pressed", "true");
    toggle.disabled = !passage.audio;
    reader.querySelector("h2").textContent = passage.title;
    reader.querySelector("article").replaceChildren(
      ...passage.paragraphs.map((text) => {
        const p = document.createElement("p");
        p.textContent = text;
        return p;
      }),
    );
    reader.hidden = false;
  };
  options.append(button);
}

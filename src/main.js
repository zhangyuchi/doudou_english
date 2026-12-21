const selectedList = new URLSearchParams(window.location.search).get("list");
const picker = document.getElementById("word-list-picker");

if (selectedList === "fltrp") {
  const loading = document.getElementById("practice-loading");
  picker.hidden = true;
  loading.hidden = false;
  try {
    await import("./app.js");
    document.getElementById("practice-workspace").hidden = false;
  } catch (error) {
    picker.hidden = false;
    document.getElementById("practice-load-error").hidden = false;
    console.error(error);
  } finally {
    loading.hidden = true;
  }
} else if (selectedList === "passages") {
  picker.hidden = true;
  document.getElementById("passages").hidden = false;
  try {
    await import("./passages.js");
  } catch {
    document.getElementById("passage-options").textContent =
      "短文加载失败，请刷新后重试。";
  }
} else if (selectedList === "ciba") {
  picker.hidden = true;
  document.getElementById("ciba-word-list").hidden = false;
  try {
    await import("./ciba.js");
  } catch (error) {
    document.getElementById("ciba-content").textContent =
      "词霸加载失败，请刷新后重试。";
    console.error(error);
  }
}

// Copy the install line, and draw the week's visitors.
const copy = document.getElementById("copy");
copy.addEventListener("click", async () => {
  await navigator.clipboard?.writeText(copy.textContent).catch(() => {});
  document.getElementById("copied").hidden = false;
});
const visits = [12, 19, 15, 31, 44, 38, 52];
const max = Math.max(...visits);
const bars = document.getElementById("bars");
for (const v of visits) {
  const li = document.createElement("li");
  li.style.height = `${(v / max) * 100}%`;
  li.title = `${v} visitors`;
  bars.appendChild(li);
}

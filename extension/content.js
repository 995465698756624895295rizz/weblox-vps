// The mirror creates a .session form when it needs an account. Its cookie
// field is `input[name=cookie]` and its button is `.cookie`. Fill the field
// from the browser's own roblox.com cookie and press the button. The cookie
// never leaves this browser: the background returns it in an extension
// message, and this script only writes it into the page's field.
const PROMPT = 'input[name="cookie"][type="password"]';
const PREFIX = "_|WARNING:-DO-NOT-SHARE-THIS.";
let sent = false;

function setValue(input, value) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set;
  setter.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
  input.dispatchEvent(new Event("change", { bubbles: true }));
}

async function fill() {
  if (sent) return true;
  const input = document.querySelector(PROMPT);
  if (!input) return false;
  const form = input.closest("form");
  const button = form?.querySelector(".cookie");
  if (!button || button.disabled) return false;
  let answer;
  try {
    answer = await chrome.runtime.sendMessage({ type: "roblox-session" });
  } catch {
    return false;
  }
  const value = typeof answer?.cookie === "string" ? answer.cookie : "";
  if (!value.startsWith(PREFIX)) return false;
  sent = true;
  input.closest("details")?.setAttribute("open", "");
  setValue(input, value);
  button.click();
  return true;
}

const observer = new MutationObserver(() => {
  void fill();
});
observer.observe(document.documentElement, { childList: true, subtree: true });
const timer = setInterval(() => {
  void fill().then((done) => {
    if (done) {
      clearInterval(timer);
      observer.disconnect();
    }
  });
}, 1000);
void fill();

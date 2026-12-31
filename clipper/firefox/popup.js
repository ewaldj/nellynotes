for (const button of document.querySelectorAll("button")) {
  button.textContent = browser.i18n.getMessage(button.dataset.mode);
  button.onclick = async () => {
    const [tab] = await browser.tabs.query({ active: true, currentWindow: true });
    const result = await browser.runtime.sendMessage({ type: "clip", mode: button.dataset.mode, tabId: tab.id });
    // Beim Wählen eines Bereichs muss das Fenster die Seite freigeben.
    if (button.dataset.mode === "pick" && result !== "failed") return window.close();
    document.getElementById("status").textContent = browser.i18n.getMessage(result);
  };
}

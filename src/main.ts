import { lang, t } from "./i18n";
import { api, initApi } from "./core/api";
import { startApp } from "./ui/app";
import "./styles.css";

document.documentElement.lang = lang;
const root = document.getElementById("app")!;
initApi()
  .then(() => (api.setMenuLanguage(lang).catch(() => {}), startApp(root)))
  .catch((e) => {
    root.textContent = t("Die Anwendung konnte nicht gestartet werden: {0}", e);
  });

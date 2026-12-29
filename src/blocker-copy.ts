import type { Reason } from "./blockers.ts";

type Actions = Record<Reason, [string, string]>;
const de: Actions = {
  workspace: ["Projektzuordnung prüfen", "Projekt und vorhandenes Repository abgleichen. Bei gebundenem Aufgabenordner die gemeinsame Quelle für den nächsten Lauf auswählen. Vor der Ausführung den tatsächlichen Pfad prüfen. Freigaben bleiben bestehen."],
  unchanged: ["Zwei Läufe ohne Fortschritt", "Der Bearbeiter meldet erneut denselben Stillstand. Die fehlende Voraussetzung klären und eine konkrete Wiedervorlage oder Frage hinterlegen. Keinen weiteren identischen Lauf starten."],
  unfinished: ["Rückmeldung fehlt", "Der Lauf endete mit einer angekündigten Rückmeldung. Ergebnis und Folgeprüfung kontrollieren. Freigaben erhalten und keine Aktion blind wiederholen."],
  internal: ["Interne Frage überfällig", "Zustellung und letzten Lauf des Empfängers prüfen. Fehlende Voraussetzung klären und erst nach Bestätigung auf der vorhandenen Karte antworten."],
  review: ["Prüfung steckt fest", "Urteil, Prüfrunden und Rückgabe an den Bearbeiter prüfen. Bei unverändertem Stand den Rückweg klären und die Prüfsperre erhalten."],
  scope: ["Auftrag und Lieferumfang vergleichen", "Offene Kriterien mit dem geplanten oder gelieferten Stand abgleichen. Fehlende Funktionen intern weiterverfolgen."],
  access: ["Zugriff prüfen", "Den gemeldeten Fehler im betroffenen Lauf prüfen. Erst die vorhandene Konfiguration und erlaubte Alternativen vergleichen."],
  answered: ["Frühere Antwort prüfen", "Prüfen, welche Aktion die Antwort abdeckt und ob die Ausführung oder der Nachweis noch fehlt."],
  evidence: ["Vorhandenen Nachweis prüfen", "Die Rückfrage mit vorhandenen Belegen abgleichen. Prüfen, ob sie bereits beantwortet oder für den nächsten Schritt entbehrlich ist."],
  handoff: ["Rückfrage an eine Person", "Klären, ob das Team die Aufgabe selbst lösen kann. Eine tatsächlich erforderliche Freigabe offen lassen."],
  failed: ["Kriterium nicht erfüllt", "Fehlgeschlagene Prüfung öffnen und die Korrektur mit dem zuständigen Team abstimmen."],
  stale: ["Wiedervorlage fällig", "Letzten Fortschritt prüfen und den nächsten ausführbaren Schritt mit Zuständigkeit und Termin festhalten."],
  unowned: ["Zuständigkeit fehlt", "Auf der bestehenden Aufgabe festlegen, wer den nächsten Schritt übernimmt."],
  stopped: ["Keine laufende Bearbeitung", "Die blockierende Voraussetzung prüfen und die nächste mögliche Arbeit intern zuweisen."],
  waiting: ["Wartet auf eine Person", "Diese Aufgabe liegt seit mindestens einem Werktag unverändert bei einer Person und hält andere Arbeit auf. Erledigen, abgeben oder den Bedarf klären."],
  stuck: ["Ausführung steckt fest", "Mehrere Läufe hintereinander sind ohne Erfolg geendet. Fehler, Agentenkonfiguration und Zuweisung prüfen, bevor ein weiterer Lauf startet."],
  definition: ["Abnahmekriterien prüfen", "Die gespeicherten Kriterien passen möglicherweise nicht mehr zum Auftrag. Den aktuellen Umfang prüfen."],
};
const en: Actions = {
  workspace: ["Check project assignment", "Match the project to the existing repository. If a task directory is bound, select the shared source for the next run. Verify its actual path before execution and preserve approvals."],
  unchanged: ["Two runs without progress", "The owner repeated the same idle report. Resolve the prerequisite or record a specific follow-up or question. Avoid another unchanged run."],
  unfinished: ["Follow-up missing", "The run ended with a promise to report back. Verify the result and continuation. Preserve approvals and avoid replaying the action."],
  internal: ["Internal question overdue", "Check delivery and the recipient’s latest run. Verify the prerequisite before answering the existing question."],
  review: ["Review stalled", "Check the verdict, round limit and return to the implementer. Repair the handoff on unchanged work and preserve the review hold."],
  scope: ["Check delivery scope", "Compare outstanding criteria with the planned or delivered result. Keep missing features assigned."],
  access: ["Check access", "Verify the reported error in the affected run. Compare existing settings and authorized alternatives first."],
  answered: ["Review earlier response", "Check what the decision covers and whether execution or verification is still missing."],
  evidence: ["Check existing evidence", "Compare the request with prior evidence. Check whether it was answered or is optional for the next step."],
  handoff: ["Request assigned to a person", "Check whether the team can handle this internally. Preserve any required approval."],
  failed: ["Criterion failed", "Review the failed check and coordinate a correction with its owner."],
  stale: ["Follow-up due", "Check recent progress and record the next executable step, owner and date."],
  unowned: ["No owner", "Assign the next step on the existing task."],
  stopped: ["No work in progress", "Verify the prerequisite and assign the next available internal action."],
  waiting: ["Waiting on a person", "This task has been with a person for at least one weekday without change and holds up other work. Complete it, hand it on or clarify the need."],
  stuck: ["Execution keeps failing", "Several consecutive runs ended without success. Check the error, the agent's configuration and the assignment before another run starts."],
  definition: ["Review acceptance criteria", "The saved criteria may no longer match the request. Verify the current scope."],
};

export const blockerCopy = {
  de: {
    tasks: "Alle Aufgaben", blockers: "Blockaden", reasons: de, priority: ["Niedrig", "Mittel", "Hoch", "Kritisch"],
    title: "Was braucht Aufmerksamkeit?", hint: "Nach Priorität gruppierte Prüffälle aus offenen Aufgaben und Abschlüssen der letzten 7 Tage. Eine Prüfung ändert keine Aufgabe.",
    failures: "{count} Läufe ohne Erfolg · {error}", checked: "Aufgaben geprüft", cases: "Prüffälle", pending: "Offene Kriterien", source: "Beleg", activity: "Letzte Aktivität",
    pendingScan: "Abhängigkeiten, Entscheidungen und Nachweise werden geprüft…", empty: "Keine passenden Prüffälle.",
    partial: "Prüfung unvollständig. Einige Quellen waren nicht verfügbar. Vor einer Entscheidung die Originalaufgabe prüfen.",
    kind: "Grund", all: "Alle Gründe", expand: "Weitere Hinweise", noData: "Prüfung fehlgeschlagen. Bitte erneut laden.",
    scopeHint: "Hinweise zur Prüfung, keine Freigaben. Aktive Läufe und ausstehende Entscheidungen bleiben bestehen.",
  },
  en: {
    tasks: "All tasks", blockers: "Blockers", reasons: en, priority: ["Low", "Medium", "High", "Critical"],
    title: "What needs attention?", hint: "Review cases by priority across open tasks and completions in the last 7 days. Checking never changes tasks.",
    failures: "{count} runs without success · {error}", checked: "Tasks checked", cases: "Cases", pending: "Pending criteria", source: "Source", activity: "Latest activity",
    pendingScan: "Checking dependencies, decisions and evidence…", empty: "No matching cases.",
    partial: "Partial scan. Some sources were unavailable. Check the original task before deciding.",
    kind: "Reason", all: "All reasons", expand: "More findings", noData: "Could not check tasks. Refresh to try again.",
    scopeHint: "These findings are for review. Active runs and pending decisions remain in place.",
  },
};

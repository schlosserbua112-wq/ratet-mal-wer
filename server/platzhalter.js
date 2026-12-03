// Platzhalter für den Spielernamen in Aussagen: das Wort NAME (in Großbuchstaben).
// Alte Schreibweisen wie ___, {NAME}, [NAME] oder <NAME> werden beim Speichern zu NAME.

export const PLATZHALTER = 'NAME';

/** Findet NAME als eigenes Wort (NAMEs geht, NAMEN nicht) und die alte Form ___. */
export const PLATZHALTER_RE = /(?<!\p{L})NAME(?!\p{Lu})|_{2,}/gu;

export const zaehlePlatzhalter = (s) => (String(s).match(PLATZHALTER_RE) || []).length;
export const hatPlatzhalter = (s) => zaehlePlatzhalter(s) > 0;

/** Setzt einen Namen für den Platzhalter ein. */
export const setzeEin = (s, name) => String(s).replace(PLATZHALTER_RE, () => name);

/** Vereinheitlicht alle Platzhalter-Schreibweisen zu NAME. */
export function vereinheitliche(s) {
  return String(s)
    .replace(/[{[<]\s*name\s*[}\]>]/giu, PLATZHALTER)
    .replace(/_{2,}/g, PLATZHALTER);
}

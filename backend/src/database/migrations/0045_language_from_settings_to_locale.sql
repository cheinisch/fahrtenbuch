-- Die Anzeigesprache steht jetzt nur noch in users.locale (Profil). Eine früher getrennt
-- gespeicherte Sprache (user_settings.settings.language) wird übernommen, damit niemand
-- nach dem Update eine andere Oberfläche sieht, und danach entfernt.
UPDATE users u
SET locale = s.settings ->> 'language'
FROM user_settings s
WHERE s.user_id = u.id
  AND s.settings ->> 'language' IN ('de', 'en', 'da', 'es', 'fi', 'fr', 'it', 'nb', 'nl', 'pl', 'pt', 'sv');

UPDATE user_settings
SET settings = settings - 'language'
WHERE settings ? 'language';

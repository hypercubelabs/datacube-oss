-- fundacao/0065: the search finds the object by title and text properties, with or without accent (pilot validation, collection search).
-- As in Palantir Foundry (searchable text properties), the index starts to store, only for the object of ontology, the searchable text derived
-- from it: `search_fields` = {property: value} of the text properties of the type. It's the same projection derived from always (the owner records,
-- the object is the source; no copy outside the index) and continues without deciding access: the query only matches the text of a property when the current rules of the
-- subject about the type release ESSA property (allowed_columns), So whoever doesn't read the column doesn't find the object for it, nor does it find the object for it.
-- result order. Title and snippet follow only with metadata. The value never returns in the search response.
-- I turn and box: `fundacao.search_fold` (one implementation only, used in the recorded vector and in the query) takes Latin accent and puts
-- it in lowercase, so "Corumbatai" finds "Corumbatai" in any index feature. `fundacao.search_prefix_query` mounts the word search for popup start.
-- The already indexed objects receive the text in migration ontologia/0024 (groups run after the Foundation).

SET LOCAL ROLE fundacao_owner;

CREATE FUNCTION fundacao.search_fold(input text) RETURNS text
  LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE
  RETURN lower(replace(replace(replace(replace(replace(translate(normalize(input, NFC),
    'ÀÁÂÃÄÅÇÈÉÊËÌÍÎÏÐÑÒÓÔÕÖØÙÚÛÜÝàáâãäåçèéêëìíîïðñòóôõöøùúûüýÿĀāĂăĄąĆćĈĉĊċČčĎďĐđĒēĔĕĖėĘęĚěĜĝĞğĠġĢģĤĥĦħĨĩĪīĬĭĮįİıĴĵĶķĸĹĺĻļĽľĿŀŁłŃńŅņŇňŉŊŋŌōŎŏŐőŔŕŖŗŘřŚśŜŝŞşŠšŢţŤťŦŧŨũŪūŬŭŮůŰűŲųŴŵŶŷŸŹźŻżŽžſ',
    'aaaaaaceeeeiiiidnoooooouuuuyaaaaaaceeeeiiiidnoooooouuuuyyaaaaaaccccccccddddeeeeeeeeeegggggggghhhhiiiiiiiiiijjkkkllllllllllnnnnnnnnnoooooorrrrrrssssssssttttttuuuuuuuuuuuuwwyyyzzzzzzs'),
    'ß', 'ss'), 'æ', 'ae'), 'Æ', 'ae'), 'œ', 'oe'), 'Œ', 'oe'));

-- Text of all properties stored (for the recorded vector, which serves only as prefilter by the GIN index; the authorization per column is in the query).
CREATE FUNCTION fundacao.search_fields_text(fields jsonb) RETURNS text
  LANGUAGE sql IMMUTABLE PARALLEL SAFE
  RETURN CASE WHEN jsonb_typeof(fields) = 'object' THEN coalesce((SELECT string_agg(f.value, ' ') FROM jsonb_each_text(fields) AS f), '') ELSE '' END;

-- Each word of the request houses with the beginning of some word of the text ("corum barr" finds "Photograph of the dam - Usina Corumbataí").
-- The word goes in quotes to to_tsquery, which breaks it with the same analyzer of the recorded text: "PED-10" and "fes-fo" break as "PED-1006"
-- and "FES-FOT-0002" break, and what the user type never becomes operator. Word without letter or number is ignored.
CREATE FUNCTION fundacao.search_prefix_query(input text) RETURNS tsquery
  LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE
  RETURN (SELECT to_tsquery('simple'::regconfig, string_agg('''' || replace(word, '''', '''''') || ''':*', ' & '))
            FROM regexp_split_to_table(fundacao.search_fold(input), '[[:space:]\\]+') AS word WHERE word ~ '[[:alnum:]]');

ALTER TABLE fundacao.search_index
  ADD COLUMN search_fields jsonb,
  ADD CONSTRAINT search_index_fields CHECK (search_fields IS NULL OR (resource_kind = 'object' AND jsonb_typeof(search_fields) = 'object'));

ALTER TABLE fundacao.search_index ALTER COLUMN search_vector
  SET EXPRESSION AS (to_tsvector('simple'::regconfig, fundacao.search_fold(title || ' ' || snippet || ' ' || fundacao.search_fields_text(search_fields))));

GRANT EXECUTE ON FUNCTION fundacao.search_fold(text), fundacao.search_fields_text(jsonb), fundacao.search_prefix_query(text) TO datacube_app;
GRANT UPDATE (search_fields) ON fundacao.search_index TO datacube_app;

ALTER TABLE fundacao.search_index FORCE ROW LEVEL SECURITY;

RESET ROLE;

-- Face suggestions settings (raw scalars, see 013-runtime-config.sql).
--   faceSuggestionsEnabled: after face recognition, name unrecognized faces
--     using the ML service's cluster-based suggestions.
--   faceSuggestionsMinSimilarity: minimum similarity (0..1) for a suggestion to
--     be accepted. 0.75 matches the ML service's FACE_SIMILARITY_THRESHOLD.
INSERT INTO runtime_config (key, value) VALUES
    ('faceSuggestionsEnabled',       'true'),
    ('faceSuggestionsMinSimilarity', '0.75');

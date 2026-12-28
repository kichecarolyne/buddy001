-- Storage setup for Buddy. Run challenge-submission-storage.sql to create the
-- private buddy-challenge-submissions bucket and its owner-folder policies.
-- The other buckets listed below must be created/configured separately when
-- their corresponding features are enabled.

-- buddy-post-media, buddy-community-media, buddy-business-media.
-- Do not make challenge submissions public by default.
-- Challenge videos should be published only after moderator approval and member consent.
-- Business promotion media should be tied to an owned draft and verified campaign.

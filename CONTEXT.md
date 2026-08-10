# dumpSiren

A Node.js CLI that mirrors metadata from the Monster Siren (塞壬唱片) public API into a local database, and lets the user search that database and download audio on demand.

## Language

**CID**:
The opaque string identifier SIREN assigns to every Song and Album (e.g. `"125029"`). It is the canonical key in our database and the CLI's user-facing handle for a track.
_Avoid_: id, songId, trackId

**Song**:
A single music track published on Monster Siren. Has a CID, a name, one or more artists, and usually belongs to an Album.
_Avoid_: track, music, tune

**Album**:
A named collection of Songs published on Monster Siren. Has a CID, a name, cover art, and an ordered track list.
_Avoid_: record, release

**Target**:
A user-supplied argument to the download command that resolves to a set of Songs — by exact CID, glob pattern, or fuzzy name match against Songs and Albums. All Targets merge into one deduplicated download plan.
_Avoid_: spec, query, selector

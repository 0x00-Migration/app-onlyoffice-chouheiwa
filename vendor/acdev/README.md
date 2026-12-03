The preload here and `backend/acde-listen.js` are identical outputs of the
official acdev 1.2.3 builder, generated from a minimal Node HTTP backend.
DocService embeds Node 20.20.0 and explicitly loads the same preload to keep
its HTTP services on private Unix sockets. Its upstream JS is unchanged.

Official CLI archive SHA-256:
`113b023c52e14beabc30b454eb36089bdcb7a271da359e3c2fcf5061c17dd249`.
The upstream license is retained alongside this file.

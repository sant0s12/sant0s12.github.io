/** The test version at /staging has its own arena and sends no alerts. */
const staging = import.meta.env.BASE_URL !== '/';

/** Settings for the /play arena. Everything here ships to the browser, so no secrets. */
export const gameConfig = {
  /** Namespace on the public Nostr relays that introduce players to each other. */
  appId: 'delossantos.ch/play',
  roomId: staging ? 'arena-staging' : 'arena',
  maxPlayers: 8,

  /**
   * ntfy.sh topic that gets a push when a visitor joins. Subscribe to it in the
   * ntfy app. It is publicly readable, so alerts never contain visitor details.
   * If someone spams it, change it here. Empty string turns alerts off.
   */
  ntfyTopic: staging ? '' : 'arena-e70bf23838e466b1',
  /** Alerts are only sent from this hostname, never from dev or previews. */
  alertHostname: 'delossantos.ch',

  /** Public player ID that gets the "host" badge. Create one at /play?host */
  hostId: '',

  /**
   * Optional TURN relays, for visitors whose network blocks direct connections:
   * [{ urls: 'turn:example.com:3478', username: '…', credential: '…' }]
   */
  turn: [] as { urls: string; username?: string; credential?: string }[],
};

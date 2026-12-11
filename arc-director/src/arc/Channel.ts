/**
 * The channel a verb holds while it runs (`VerbDef.channels`): its body (the default: moving, fighting, using things), its
 * voice (`say`), or none (`remember`, `law`, `wait`). A game adds its own (`'hands'`, to drink while walking). A channel
 * is for what cannot happen at once: a step waits while another holds its channel. A verb that waits on nothing and
 * makes nothing wait is on `None`, for a character too. Who runs a verb is not a channel's say: what a runner may run
 * is its kit, and whom a handler is written for is the verb's `runner` (`Verbs.add`).
 */
export const Channel = { Body: 'body', Voice: 'voice', None: '' } as const;
export type Channel = (typeof Channel)[keyof typeof Channel] | (string & {});

/** Which channels are free now, by name; one no verb names reads as not free. */
export interface FreeChannels {
	readonly [channel:string]:boolean;
}

/**
 * The channels a verb can run on, as a test over which are free: `(c) => c.body && (c.leftHand || c.rightHand)`. It
 * takes the fewest channels that pass (`takenChannels`).
 */
export type ChannelTest = (free:FreeChannels)=>boolean;

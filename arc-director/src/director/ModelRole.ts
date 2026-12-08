/** The model roles the library reserves: no model may be added under one. */
export const ModelRole = {
	/** No model: a runner's `systemOne` set so has no System One, whatever the default is. */
	None: 'none',
} as const;
export type ModelRole = (typeof ModelRole)[keyof typeof ModelRole] | (string & {});

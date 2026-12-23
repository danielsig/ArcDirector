import { type GameObject } from '@arc-director/kindling';
import { Wallet } from '../engine/components';

export function coinsOf(go:GameObject):number {
	return go.getComponent(Wallet)?.coins ?? 0;
}

export function transferCoins(from:GameObject, to:GameObject, amount:number):string | null {
	if (amount <= 0 || !Number.isFinite(amount)) {
		return 'bad amount';
	}
	const pay = Math.floor(amount);
	const src = from.getOrAddComponent(Wallet);
	if (src.coins < pay) {
		return `only ${src.coins} gold in purse`;
	}
	src.coins -= pay;
	to.getOrAddComponent(Wallet).coins += pay;
	return null;
}

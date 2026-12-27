<script setup lang="ts" generic="T extends string">
/**
 * Vertical tabs down the left of a panel, the open one a gold pad: the pause menu's pages, the model picker's jobs. Each
 * tab may show a mark before its name (`mark`, handed the tab); what follows the tabs sits at the rail's foot. On a narrow
 * screen the tabs wrap into rows over the page.
 */
defineProps<{
	tabs:readonly { id:T; label:string }[];
	/** What the tabs pick between, for a screen reader. */
	label:string;
}>();

const picked = defineModel<T>({ required: true });
</script>

<template>
	<nav class="rail" role="tablist" :aria-label="label">
		<button
			v-for="tab in tabs"
			:key="tab.id"
			type="button"
			role="tab"
			class="tab"
			:aria-selected="picked === tab.id"
			:class="{ on: picked === tab.id }"
			@click.stop="picked = tab.id"
		>
			<slot name="mark" :tab="tab" />
			{{ tab.label }}
		</button>
		<slot />
	</nav>
</template>

<style scoped>
.rail {
	flex: 0 0 var(--rail-width, 200px);
	display: flex;
	flex-direction: column;
	gap: 4px;
	padding: 8px 16px 4px 0;
}

/* Plain text tabs; the open page is a gold pad. */
.tab {
	display: flex;
	align-items: center;
	gap: 10px;
	text-align: left;
	padding: 8px 12px;
	font: inherit;
	font-size: var(--rail-font, 21px);
	font-weight: 700;
	color: inherit;
	background: none;
	border: 0;
	border-radius: var(--radius-small);
	cursor: pointer;
	transition: background var(--quick) var(--ease-out);
}

.tab:hover {
	background: var(--ink-soft);
}

.tab.on,
.tab.on:hover {
	background: var(--gold);
}

.tab:focus-visible {
	outline: var(--line-thin) solid var(--gold-deep);
	outline-offset: 2px;
}

@media (max-width: 560px) {
	.rail {
		flex: 0 0 auto;
		flex-direction: row;
		flex-wrap: wrap;
		padding: 0 0 8px;
	}

	.tab {
		font-size: 16px;
		padding: 6px 10px;
	}
}
</style>

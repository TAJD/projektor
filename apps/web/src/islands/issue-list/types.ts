export interface ProjectMeta {
	id: string;
	key: string;
	name: string;
	description: string | null;
	/** Optional display colour (hex or named); null = no colour. */
	color: string | null;
}

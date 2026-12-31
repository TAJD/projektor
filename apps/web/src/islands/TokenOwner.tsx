export function TokenOwner({ name, email }: { name?: string; email?: string }) {
	return (
		<>
			{name}
			<div class="text-text-muted">{email}</div>
		</>
	);
}

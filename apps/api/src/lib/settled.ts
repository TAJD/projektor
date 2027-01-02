export function startedEarly<T>(p: Promise<T>): Promise<T> {
	p.catch(() => {});
	return p;
}

// A settled read's value, or its error rethrown. updateIssue settles its parallel reads
// first and unwraps them in the order the checks used to run one by one, so the error a
// caller gets when several checks fail is the same as before.
export function settledValue<T>(r: PromiseSettledResult<T>): T {
	if (r.status === "rejected") throw r.reason;
	return r.value;
}

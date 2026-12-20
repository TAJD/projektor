import { fireEvent, render, screen } from "@testing-library/preact";
import { describe, expect, it, vi } from "vitest";
import { useConfirm } from "./useConfirm";

function Harness({ onAnswer }: { onAnswer: (ok: boolean) => void }) {
	const { ask, dialog } = useConfirm();
	return (
		<>
			<button
				type="button"
				onClick={async () =>
					onAnswer(await ask({ title: "Sure?", confirmLabel: "Do it", message: "m" }))
				}
			>
				Ask
			</button>
			{dialog}
		</>
	);
}

async function answerWith(act: () => void) {
	const onAnswer = vi.fn();
	render(<Harness onAnswer={onAnswer} />);
	fireEvent.click(screen.getByRole("button", { name: "Ask" }));
	await screen.findByRole("dialog", { name: "Sure?" });
	act();
	await vi.waitFor(() => expect(onAnswer).toHaveBeenCalledTimes(1));
	expect(screen.queryByRole("dialog")).toBeNull();
	return onAnswer.mock.calls[0]?.[0];
}

describe("useConfirm", () => {
	it("is true on confirm", async () => {
		expect(await answerWith(() => fireEvent.click(screen.getByText("Do it")))).toBe(true);
	});

	it("is false on cancel", async () => {
		expect(await answerWith(() => fireEvent.click(screen.getByText("Cancel")))).toBe(false);
	});

	it("is false on a backdrop click", async () => {
		const backdrop = () => screen.getByRole("dialog").parentElement as HTMLElement;
		expect(await answerWith(() => fireEvent.click(backdrop()))).toBe(false);
	});

	it("is false on Escape", async () => {
		const pressEscape = () => fireEvent.keyDown(screen.getByText("Do it"), { key: "Escape" });
		expect(await answerWith(pressEscape)).toBe(false);
	});
});

type IconProps = Readonly<{ className?: string; "aria-hidden"?: "true" }>;

function outlineIcon(d: string) {
	return function Icon({ className }: IconProps) {
		return (
			<svg
				xmlns="http://www.w3.org/2000/svg"
				fill="none"
				viewBox="0 0 24 24"
				stroke-width={1.5}
				stroke="currentColor"
				aria-hidden="true"
				data-slot="icon"
				class={className}
			>
				<path stroke-linecap="round" stroke-linejoin="round" d={d} />
			</svg>
		);
	};
}

export const ArrowDownIcon = outlineIcon("M19.5 13.5 12 21m0 0-7.5-7.5M12 21V3");
export const ArrowLeftIcon = outlineIcon("M10.5 19.5 3 12m0 0 7.5-7.5M3 12h18");
export const ArrowRightIcon = outlineIcon("M13.5 4.5 21 12m0 0-7.5 7.5M21 12H3");
export const ArrowUpIcon = outlineIcon("M4.5 10.5 12 3m0 0 7.5 7.5M12 3v18");
export const SearchIcon = outlineIcon(
	"m21 21-5.197-5.197m0 0A7.5 7.5 0 1 0 5.196 5.196a7.5 7.5 0 0 0 10.607 10.607Z"
);
export const Bars3Icon = outlineIcon("M3.75 6.75h16.5M3.75 12h16.5m-16.5 5.25h16.5");
export const BookOpenIcon = outlineIcon(
	"M12 6.042A8.967 8.967 0 0 0 6 3.75c-1.052 0-2.062.18-3 .512v14.25A8.987 8.987 0 0 1 6 18c2.305 0 4.408.867 6 2.292m0-14.25a8.966 8.966 0 0 1 6-2.292c1.052 0 2.062.18 3 .512v14.25A8.987 8.987 0 0 0 18 18a8.967 8.967 0 0 0-6 2.292m0-14.25v14.25"
);
export const CheckIcon = outlineIcon("m4.5 12.75 6 6 9-13.5");
export const ChevronDownIcon = outlineIcon("m19.5 8.25-7.5 7.5-7.5-7.5");
export const ChevronRightIcon = outlineIcon("m8.25 4.5 7.5 7.5-7.5 7.5");
export const CubeIcon = outlineIcon(
	"m21 7.5-9-5.25L3 7.5m18 0-9 5.25m9-5.25v9l-9 5.25M3 7.5l9 5.25M3 7.5v9l9 5.25m0-9v9"
);
export const DocumentDuplicateIcon = outlineIcon(
	"M15.75 17.25v3.375c0 .621-.504 1.125-1.125 1.125h-9.75a1.125 1.125 0 0 1-1.125-1.125V7.875c0-.621.504-1.125 1.125-1.125H6.75a9.06 9.06 0 0 1 1.5.124m7.5 10.376h3.375c.621 0 1.125-.504 1.125-1.125V11.25c0-4.46-3.243-8.161-7.5-8.876a9.06 9.06 0 0 0-1.5-.124H9.375c-.621 0-1.125.504-1.125 1.125v3.5m7.5 10.375H9.375a1.125 1.125 0 0 1-1.125-1.125v-9.25m12 6.625v-1.875a3.375 3.375 0 0 0-3.375-3.375h-1.5a1.125 1.125 0 0 1-1.125-1.125v-1.5a3.375 3.375 0 0 0-3.375-3.375H9.75"
);
export const DocumentIcon = outlineIcon(
	"M19.5 14.25v-2.625a3.375 3.375 0 0 0-3.375-3.375h-1.5A1.125 1.125 0 0 1 13.5 7.125v-1.5a3.375 3.375 0 0 0-3.375-3.375H8.25m2.25 0H5.625c-.621 0-1.125.504-1.125 1.125v17.25c0 .621.504 1.125 1.125 1.125h12.75c.621 0 1.125-.504 1.125-1.125V11.25a9 9 0 0 0-9-9Z"
);
export const ExclamationTriangleIcon = outlineIcon(
	"M12 9v3.75m-9.303 3.376c-.866 1.5.217 3.374 1.948 3.374h14.71c1.73 0 2.813-1.874 1.948-3.374L13.949 3.378c-.866-1.5-3.032-1.5-3.898 0L2.697 16.126ZM12 15.75h.007v.008H12v-.008Z"
);
export const InformationCircleIcon = outlineIcon(
	"m11.25 11.25.041-.02a.75.75 0 0 1 1.063.852l-.708 2.836a.75.75 0 0 0 1.063.853l.041-.021M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0Zm-9-3.75h.008v.008H12V8.25Z"
);
export const LinkIcon = outlineIcon(
	"M13.19 8.688a4.5 4.5 0 0 1 1.242 7.244l-4.5 4.5a4.5 4.5 0 0 1-6.364-6.364l1.757-1.757m13.35-.622 1.757-1.757a4.5 4.5 0 0 0-6.364-6.364l-4.5 4.5a4.5 4.5 0 0 0 1.242 7.244"
);
export const ListBulletIcon = outlineIcon(
	"M8.25 6.75h12M8.25 12h12m-12 5.25h12M3.75 6.75h.007v.008H3.75V6.75Zm.375 0a.375.375 0 1 1-.75 0 .375.375 0 0 1 .75 0ZM3.75 12h.007v.008H3.75V12Zm.375 0a.375.375 0 1 1-.75 0 .375.375 0 0 1 .75 0Zm-.375 5.25h.007v.008H3.75v-.008Zm.375 0a.375.375 0 1 1-.75 0 .375.375 0 0 1 .75 0Z"
);
export const LockClosedIcon = outlineIcon(
	"M16.5 10.5V6.75a4.5 4.5 0 1 0-9 0v3.75m-.75 11.25h10.5a2.25 2.25 0 0 0 2.25-2.25v-6.75a2.25 2.25 0 0 0-2.25-2.25H6.75a2.25 2.25 0 0 0-2.25 2.25v6.75a2.25 2.25 0 0 0 2.25 2.25Z"
);
export const PencilIcon = outlineIcon(
	"m16.862 4.487 1.687-1.688a1.875 1.875 0 1 1 2.652 2.652L6.832 19.82a4.5 4.5 0 0 1-1.897 1.13l-2.685.8.8-2.685a4.5 4.5 0 0 1 1.13-1.897L16.863 4.487Zm0 0L19.5 7.125"
);
export const PlusIcon = outlineIcon("M12 4.5v15m7.5-7.5h-15");
export const XMarkIcon = outlineIcon("M6 18 18 6M6 6l12 12");

/** The small mark shares its silhouette with the pinned tab and PWA icons. */
export function InkiteLogo({ markOnly = false, className }: { markOnly?: boolean; className: string }) {
    return (
        <svg
            className={className}
            viewBox={markOnly ? '390 156 784 504' : '390 156 784 720'}
            fill="currentColor"
            aria-hidden={markOnly || undefined}
            role={markOnly ? undefined : 'img'}
            aria-label={markOnly ? undefined : 'Inkite'}
        >
            <use href="/mask-icon.svg#inkite" />
            {!markOnly && (
                <g>
                    <path d="M504 727h28v141h-28z" />
                    <path d="M560 764h26v16c6-12 19-19 36-19 27 0 43.5 17 43.5 46v61H640v-56c0-19-9-28-25-28-18 0-29 12-29 31v53h-26z" />
                    <path d="M688 721h26v86l41-43h32l-46 46 51 58h-33l-35-45-10 10v35h-26z" />
                    <circle cx="817" cy="734" r="15" />
                    <path d="M804 764h26v104h-26zM863 736h25v28h31v21h-31v48c0 11 5 16 16 16 6 0 10-1 15-3v21c-7 3-14 4-22 4-23 0-34-12-34-35v-51h-18v-21h18z" />
                    <path fillRule="evenodd" d="M1039 824h-83c2 17 13 27 31 27 12 0 21-5 25-13l25 1c-6 20-26 33-51 33-34 0-57-22-57-56 0-33 23-55 56-55 32 0 54 22 54 55zM956 806h57c-2-15-13-24-28-24-16 0-26 9-29 24Z" />
                </g>
            )}
        </svg>
    )
}

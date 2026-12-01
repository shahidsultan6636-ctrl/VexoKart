import React from 'react';

interface VexoLogoProps {
  size?: 'sm' | 'md';
  onClick?: () => void;
}

export const VexoLogo: React.FC<VexoLogoProps> = ({ size = 'md', onClick }) => {
  const iconSize = size === 'sm' ? 28 : 32;
  const textSize = size === 'sm' ? 'text-lg' : 'text-xl';

  return (
    <button
      type="button"
      onClick={onClick}
      className="inline-flex items-center gap-2.5 whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#EA580C] rounded-lg cursor-pointer"
      aria-label="VexoKart Home"
    >
      <svg
        width={iconSize}
        height={iconSize}
        viewBox="0 0 36 36"
        fill="none"
        xmlns="http://www.w3.org/2000/svg"
        aria-hidden="true"
        className="shrink-0"
      >
        <rect width="36" height="36" rx="9" fill="#F5C518" />
        <path
          d="M9.5 11.5H13L16.2 21.8C16.4 22.5 17.05 23 17.8 23H24.6C25.35 23 26 22.5 26.2 21.8L28 15.2H14.2"
          stroke="#18181B"
          strokeWidth="2.4"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        <circle cx="17.5" cy="26.8" r="1.8" fill="#18181B" />
        <circle cx="24.5" cy="26.8" r="1.8" fill="#EA580C" />
        <path
          d="M23.5 9.5L26.5 12.5"
          stroke="#EA580C"
          strokeWidth="2.2"
          strokeLinecap="round"
        />
      </svg>
      <span className={`font-display font-extrabold tracking-tight text-[#18181B] ${textSize}`}>
        Vexo<span className="text-[#EA580C]">Kart</span>
      </span>
    </button>
  );
};

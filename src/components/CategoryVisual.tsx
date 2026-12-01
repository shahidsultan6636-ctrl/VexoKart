import React, { useState } from 'react';
import {
  UtensilsCrossed,
  Coffee,
  Package,
  Lamp,
  Home,
  Droplets,
  ChefHat,
  Layers,
  Disc,
  Sparkles,
  Box,
  Grid2x2,
} from 'lucide-react';

interface CategoryVisualProps {
  slug: string;
  name: string;
  imageUrl?: string | null;
  compact?: boolean;
}

function getCategoryIcon(slug: string) {
  switch (slug) {
    case 'kitchen-accessories':
      return ChefHat;
    case 'crockery':
      return Disc;
    case 'dinner-sets':
      return UtensilsCrossed;
    case 'tea-and-coffee-mugs':
      return Coffee;
    case 'serving-trays':
      return Layers;
    case 'storage-containers':
      return Package;
    case 'kitchen-tools':
      return Sparkles;
    case 'home-decor':
      return Lamp;
    case 'household-products':
      return Home;
    case 'water-bottles':
      return Droplets;
    case 'dining-accessories':
      return Box;
    default:
      return Grid2x2;
  }
}

export const CategoryVisual: React.FC<CategoryVisualProps> = ({
  slug,
  name,
  imageUrl,
  compact = false,
}) => {
  const [imgError, setImgError] = useState(false);
  const Icon = getCategoryIcon(slug);

  if (imageUrl && !imgError) {
    return (
      <div className="relative w-full h-full overflow-hidden bg-[#F2F1ED]">
        <img
          src={imageUrl}
          alt={name}
          referrerPolicy="no-referrer"
          onError={() => setImgError(true)}
          className="w-full h-full object-cover transition-transform duration-300 group-hover:scale-[1.03]"
          loading="lazy"
        />
      </div>
    );
  }

  return (
    <div className="w-full h-full flex flex-col items-center justify-center bg-[#F4F3EE] text-[#18181B] p-4">
      <div
        className={`flex items-center justify-center rounded-xl bg-white border border-zinc-200/80 text-[#18181B] ${
          compact ? 'w-11 h-11' : 'w-14 h-14'
        }`}
      >
        <Icon className={compact ? 'w-5 h-5 text-[#EA580C]' : 'w-6 h-6 text-[#EA580C]'} strokeWidth={1.75} />
      </div>
    </div>
  );
};

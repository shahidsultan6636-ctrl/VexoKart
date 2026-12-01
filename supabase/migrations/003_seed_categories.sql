-- VexoKart Seed Migration 003
-- Seeds the 12 core VexoKart Home & Kitchen categories and initial store settings

INSERT INTO public.categories (name, slug, description, sort_order, is_active)
VALUES
  ('Kitchen Accessories', 'kitchen-accessories', 'Everyday organizers, sink caddies, trivets, and countertop essentials.', 1, TRUE),
  ('Crockery', 'crockery', 'Stoneware bowls, ceramic plates, serving platters, and everyday tableware.', 2, TRUE),
  ('Dinner Sets', 'dinner-sets', 'Complete multi-piece family dinnerware sets for daily dining and hosting.', 3, TRUE),
  ('Tea and Coffee Mugs', 'tea-and-coffee-mugs', 'Hand-glazed ceramic mugs, insulated cups, and chai glass sets.', 4, TRUE),
  ('Serving Trays', 'serving-trays', 'Wood, brass, and matte-finished trays for tea, snacks, and table service.', 5, TRUE),
  ('Storage Containers', 'storage-containers', 'Airtight borosilicate glass jars, pantry canisters, and spice boxes.', 6, TRUE),
  ('Kitchen Tools', 'kitchen-tools', 'Prep utensils, peelers, strainers, spatulas, and chopping boards.', 7, TRUE),
  ('Home Decor', 'home-decor', 'Minimalist ceramic vases, table accents, and warm indoor lighting pieces.', 8, TRUE),
  ('Household Products', 'household-products', 'Utility baskets, laundry organizers, and daily household essentials.', 9, TRUE),
  ('Water Bottles', 'water-bottles', 'Vacuum-insulated steel flasks, copper bottles, and desk carafes.', 10, TRUE),
  ('Dining Accessories', 'dining-accessories', 'Cutlery holders, salt and pepper shakers, coasters, and table mats.', 11, TRUE),
  ('Other Home Products', 'other-home-products', 'Curated multi-purpose utility items for modern Indian homes.', 12, TRUE)
ON CONFLICT (slug) DO UPDATE
SET name = EXCLUDED.name,
    description = EXCLUDED.description,
    sort_order = EXCLUDED.sort_order;

INSERT INTO public.store_settings (
  store_name,
  tagline,
  delivery_fee,
  free_delivery_threshold,
  cod_enabled,
  online_payment_enabled,
  invoice_prefix
)
SELECT
  'VexoKart',
  'Shop Online, Shop Smart.',
  49.00,
  499.00,
  TRUE,
  FALSE,
  'VK'
WHERE NOT EXISTS (SELECT 1 FROM public.store_settings);

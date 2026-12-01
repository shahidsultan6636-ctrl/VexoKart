-- VexoKart Row Level Security (RLS) & Triggers Migration 002
-- Protects customer PII, orders, carts, and admin-only resources

-- Helper: updated_at trigger function
CREATE OR REPLACE FUNCTION public.update_updated_at_column()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  NEW.updated_at = NOW();
  RETURN NEW;
END;
$$;

-- Helper: safely check admin role without RLS recursion
CREATE OR REPLACE FUNCTION public.is_admin()
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.profiles
    WHERE id = auth.uid()
      AND role IN ('admin', 'super_admin')
      AND is_active = TRUE
  );
$$;

-- Trigger: Automatically create profile, cart, and wishlist on new auth.users signup
-- Always forces role = 'customer' on signup to prevent privilege escalation
CREATE OR REPLACE FUNCTION public.handle_new_user()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_name TEXT;
  v_phone TEXT;
BEGIN
  v_name := COALESCE(
    NULLIF(trim(NEW.raw_user_meta_data ->> 'full_name'), ''),
    split_part(COALESCE(NEW.email, 'Customer'), '@', 1)
  );
  v_phone := NULLIF(trim(NEW.raw_user_meta_data ->> 'phone'), '');
  IF v_phone IS NOT NULL AND v_phone !~ '^[6-9][0-9]{9}$' THEN
    v_phone := NULL;
  END IF;

  INSERT INTO public.profiles (id, full_name, email, phone, role)
  VALUES (NEW.id, v_name, NEW.email, v_phone, 'customer')
  ON CONFLICT (id) DO NOTHING;

  INSERT INTO public.carts (user_id)
  VALUES (NEW.id)
  ON CONFLICT (user_id) DO NOTHING;

  INSERT INTO public.wishlists (user_id)
  VALUES (NEW.id)
  ON CONFLICT (user_id) DO NOTHING;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS on_auth_user_created ON auth.users;
CREATE TRIGGER on_auth_user_created
  AFTER INSERT ON auth.users
  FOR EACH ROW EXECUTE FUNCTION public.handle_new_user();

-- Attach updated_at triggers
DO $$
DECLARE
  tbl TEXT;
BEGIN
  FOREACH tbl IN ARRAY ARRAY[
    'profiles', 'addresses', 'categories', 'products', 'product_variants',
    'inventory', 'carts', 'cart_items', 'orders', 'payments', 'coupons',
    'shipments', 'pickup_requests', 'courier_accounts', 'store_settings',
    'banners', 'wishlists'
  ]
  LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS trg_%I_updated_at ON public.%I;', tbl, tbl);
    EXECUTE format(
      'CREATE TRIGGER trg_%I_updated_at BEFORE UPDATE ON public.%I FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();',
      tbl, tbl
    );
  END LOOP;
END;
$$;

-- Enable RLS on all 25 tables
ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.addresses ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.categories ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.products ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.product_images ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.product_variants ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.inventory ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.carts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.cart_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.orders ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.order_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.payments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.coupons ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.coupon_usage ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.shipments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.shipment_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.pickup_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.shipping_labels ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.courier_accounts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.store_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.banners ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.wishlists ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.wishlist_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.notifications ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.admin_activity_logs ENABLE ROW LEVEL SECURITY;

-- PROFILES POLICIES
CREATE POLICY "Users can view own profile" ON public.profiles
  FOR SELECT USING (auth.uid() = id OR public.is_admin());

CREATE POLICY "Users can update own safe profile fields" ON public.profiles
  FOR UPDATE USING (auth.uid() = id)
  WITH CHECK (
    auth.uid() = id
    AND role = (SELECT p.role FROM public.profiles p WHERE p.id = auth.uid())
  );

CREATE POLICY "Admins can manage profiles" ON public.profiles
  FOR ALL USING (public.is_admin());

-- ADDRESSES POLICIES
CREATE POLICY "Users manage own addresses" ON public.addresses
  FOR ALL USING (auth.uid() = user_id)
  WITH CHECK (auth.uid() = user_id);

CREATE POLICY "Admins view addresses" ON public.addresses
  FOR SELECT USING (public.is_admin());

-- PUBLIC CATALOG READ POLICIES
CREATE POLICY "Anyone can view active categories" ON public.categories
  FOR SELECT USING (is_active = TRUE OR public.is_admin());
CREATE POLICY "Admins manage categories" ON public.categories
  FOR ALL USING (public.is_admin());

CREATE POLICY "Anyone can view published products" ON public.products
  FOR SELECT USING (status = 'published' OR public.is_admin());
CREATE POLICY "Admins manage products" ON public.products
  FOR ALL USING (public.is_admin());

CREATE POLICY "Anyone can view product images of visible products" ON public.product_images
  FOR SELECT USING (
    EXISTS (SELECT 1 FROM public.products p WHERE p.id = product_id AND (p.status = 'published' OR public.is_admin()))
  );
CREATE POLICY "Admins manage product images" ON public.product_images
  FOR ALL USING (public.is_admin());

CREATE POLICY "Anyone can view active variants of visible products" ON public.product_variants
  FOR SELECT USING (
    is_active = TRUE AND EXISTS (SELECT 1 FROM public.products p WHERE p.id = product_id AND (p.status = 'published' OR public.is_admin()))
  );
CREATE POLICY "Admins manage product variants" ON public.product_variants
  FOR ALL USING (public.is_admin());

CREATE POLICY "Anyone can view inventory for published products" ON public.inventory
  FOR SELECT USING (
    EXISTS (SELECT 1 FROM public.products p WHERE p.id = product_id AND (p.status = 'published' OR public.is_admin()))
  );
CREATE POLICY "Admins manage inventory" ON public.inventory
  FOR ALL USING (public.is_admin());

-- CARTS & CART_ITEMS POLICIES
CREATE POLICY "Users manage own cart" ON public.carts
  FOR ALL USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);

CREATE POLICY "Users manage own cart items" ON public.cart_items
  FOR ALL USING (
    EXISTS (SELECT 1 FROM public.carts c WHERE c.id = cart_id AND c.user_id = auth.uid())
  )
  WITH CHECK (
    EXISTS (SELECT 1 FROM public.carts c WHERE c.id = cart_id AND c.user_id = auth.uid())
  );

-- WISHLISTS & WISHLIST_ITEMS POLICIES
CREATE POLICY "Users manage own wishlist" ON public.wishlists
  FOR ALL USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);

CREATE POLICY "Users manage own wishlist items" ON public.wishlist_items
  FOR ALL USING (
    EXISTS (SELECT 1 FROM public.wishlists w WHERE w.id = wishlist_id AND w.user_id = auth.uid())
  )
  WITH CHECK (
    EXISTS (SELECT 1 FROM public.wishlists w WHERE w.id = wishlist_id AND w.user_id = auth.uid())
  );

-- ORDERS & ORDER_ITEMS POLICIES (Read own; mutations handled via secure server-side APIs)
CREATE POLICY "Users view own orders" ON public.orders
  FOR SELECT USING (auth.uid() = user_id OR public.is_admin());
CREATE POLICY "Admins manage orders" ON public.orders
  FOR ALL USING (public.is_admin());

CREATE POLICY "Users view own order items" ON public.order_items
  FOR SELECT USING (
    EXISTS (SELECT 1 FROM public.orders o WHERE o.id = order_id AND (o.user_id = auth.uid() OR public.is_admin()))
  );
CREATE POLICY "Admins manage order items" ON public.order_items
  FOR ALL USING (public.is_admin());

-- PAYMENTS POLICIES
CREATE POLICY "Users view own payments" ON public.payments
  FOR SELECT USING (auth.uid() = user_id OR public.is_admin());
CREATE POLICY "Admins manage payments" ON public.payments
  FOR ALL USING (public.is_admin());

-- COUPONS & USAGE POLICIES
CREATE POLICY "Authenticated users view active coupons" ON public.coupons
  FOR SELECT USING ((is_active = TRUE AND (expires_at IS NULL OR expires_at > NOW())) OR public.is_admin());
CREATE POLICY "Admins manage coupons" ON public.coupons
  FOR ALL USING (public.is_admin());

CREATE POLICY "Users view own coupon usage" ON public.coupon_usage
  FOR SELECT USING (auth.uid() = user_id OR public.is_admin());
CREATE POLICY "Admins manage coupon usage" ON public.coupon_usage
  FOR ALL USING (public.is_admin());

-- SHIPMENTS, EVENTS, PICKUPS, LABELS, COURIERS
CREATE POLICY "Users view own shipments" ON public.shipments
  FOR SELECT USING (
    EXISTS (SELECT 1 FROM public.orders o WHERE o.id = order_id AND (o.user_id = auth.uid() OR public.is_admin()))
  );
CREATE POLICY "Admins manage shipments" ON public.shipments
  FOR ALL USING (public.is_admin());

CREATE POLICY "Users view own shipment events" ON public.shipment_events
  FOR SELECT USING (
    EXISTS (SELECT 1 FROM public.orders o WHERE o.id = order_id AND (o.user_id = auth.uid() OR public.is_admin()))
  );
CREATE POLICY "Admins manage shipment events" ON public.shipment_events
  FOR ALL USING (public.is_admin());

CREATE POLICY "Admins manage pickup requests" ON public.pickup_requests
  FOR ALL USING (public.is_admin());

CREATE POLICY "Admins manage shipping labels" ON public.shipping_labels
  FOR ALL USING (public.is_admin());

CREATE POLICY "Admins manage courier accounts" ON public.courier_accounts
  FOR ALL USING (public.is_admin());

-- STORE SETTINGS & BANNERS
CREATE POLICY "Anyone can view store settings" ON public.store_settings
  FOR SELECT USING (TRUE);
CREATE POLICY "Admins manage store settings" ON public.store_settings
  FOR ALL USING (public.is_admin());

CREATE POLICY "Anyone can view active banners" ON public.banners
  FOR SELECT USING (is_active = TRUE OR public.is_admin());
CREATE POLICY "Admins manage banners" ON public.banners
  FOR ALL USING (public.is_admin());

-- NOTIFICATIONS & ADMIN LOGS
CREATE POLICY "Users view and mark own notifications" ON public.notifications
  FOR SELECT USING (auth.uid() = user_id OR public.is_admin());
CREATE POLICY "Users update own notifications" ON public.notifications
  FOR UPDATE USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);
CREATE POLICY "Admins manage notifications" ON public.notifications
  FOR ALL USING (public.is_admin());

CREATE POLICY "Admins view and insert activity logs" ON public.admin_activity_logs
  FOR ALL USING (public.is_admin());

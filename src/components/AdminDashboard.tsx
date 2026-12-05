import React, { useEffect, useState } from 'react';
import {
  Package,
  Plus,
  Upload,
  Trash2,
  Edit3,
  Boxes,
  FolderTree,
  ShieldCheck,
  AlertCircle,
  CheckCircle2,
  Star,
  RefreshCw,
  Tag,
  Settings,
  ShoppingBag,
  FileSpreadsheet,
  RotateCcw,
  BarChart3,
} from 'lucide-react';
import { AdminCouponsAndSettings } from './AdminCouponsAndSettings';
import { AdminShippingConsole } from './AdminShippingConsole';
import { AdminGstInvoices } from './AdminGstInvoices';
import { AdminReturnsAndRefunds } from './AdminReturnsAndRefunds';
import { AdminAnalyticsDashboard } from './AdminAnalyticsDashboard';
import type {
  CategoryItem,
  InventoryRecord,
  ProductImageItem,
  ProductStatus,
  ProductVariantItem,
  RlsVerificationCheck,
  StockAdjustmentLog,
  StorefrontProduct,
} from '../types/vexokart';

interface AdminDashboardProps {
  accessToken: string;
  onCatalogChanged: () => void;
}

type AdminSection = 'analytics' | 'products' | 'inventory' | 'categories' | 'coupons' | 'settings' | 'orders' | 'returns' | 'gst' | 'rls';

export const AdminDashboard: React.FC<AdminDashboardProps> = ({
  accessToken,
  onCatalogChanged,
}) => {
  const [section, setSection] = useState<AdminSection>('products');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [verifiedEmail, setVerifiedEmail] = useState<string>('');
  const [stats, setStats] = useState({
    totalProducts: 0,
    publishedProducts: 0,
    outOfStockProducts: 0,
    lowStockProducts: 0,
    totalCategories: 0,
    totalCustomers: 0,
  });

  // Data collections
  const [products, setProducts] = useState<StorefrontProduct[]>([]);
  const [categories, setCategories] = useState<CategoryItem[]>([]);
  const [inventory, setInventory] = useState<InventoryRecord[]>([]);
  const [invLogs, setInvLogs] = useState<StockAdjustmentLog[]>([]);
  const [rlsChecks, setRlsChecks] = useState<RlsVerificationCheck[]>([]);

  // Product Form State
  const [showProductForm, setShowProductForm] = useState(false);
  const [editingProductId, setEditingProductId] = useState<string | null>(null);
  const [pName, setPName] = useState('');
  const [pSku, setPSku] = useState('');
  const [pCategoryId, setPCategoryId] = useState('');
  const [pBrand, setPBrand] = useState('VexoKart');
  const [pDescription, setPDescription] = useState('');
  const [pKeywords, setPKeywords] = useState('');
  const [pHsn, setPHsn] = useState('');
  const [pMrp, setPMrp] = useState('');
  const [pSellingPrice, setPSellingPrice] = useState('');
  const [pGstRate, setPGstRate] = useState('18');
  const [pWeight, setPWeight] = useState('500');
  const [pLength, setPLength] = useState('20');
  const [pBreadth, setPBreadth] = useState('15');
  const [pHeight, setPHeight] = useState('10');
  const [pStock, setPStock] = useState('10');
  const [pLowThreshold, setPLowThreshold] = useState('5');
  const [pStatus, setPStatus] = useState<ProductStatus>('published');
  const [pFeatured, setPFeatured] = useState(false);
  const [pFragile, setPFragile] = useState(false);
  const [pImages, setPImages] = useState<ProductImageItem[]>([]);
  const [pVariants, setPVariants] = useState<ProductVariantItem[]>([]);
  const [uploadingImage, setUploadingImage] = useState(false);
  const [savingProduct, setSavingProduct] = useState(false);
  const [formMsg, setFormMsg] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  // Category Form State
  const [catName, setCatName] = useState('');
  const [catParentId, setCatParentId] = useState('');
  const [catDesc, setCatDesc] = useState('');
  const [savingCat, setSavingCat] = useState(false);

  // Inventory adjustment state
  const [adjustingId, setAdjustingId] = useState<string | null>(null);
  const [adjStockValue, setAdjStockValue] = useState('');
  const [adjThresholdValue, setAdjThresholdValue] = useState('');
  const [adjReason, setAdjReason] = useState('Stock count update');

  const authHeaders = {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${accessToken}`,
  };

  const loadAdminData = async () => {
    setLoading(true);
    setError(null);
    try {
      const verifyRes = await fetch('/api/admin/verify', { headers: authHeaders });
      const verifyData = await verifyRes.json();
      if (!verifyRes.ok) {
        setError(verifyData.error || 'Admin verification failed.');
        setLoading(false);
        return;
      }
      setVerifiedEmail(verifyData.email || '');
      if (verifyData.stats) setStats(verifyData.stats);

      const [prodRes, catRes, invRes] = await Promise.all([
        fetch('/api/admin/products', { headers: authHeaders }),
        fetch('/api/admin/categories', { headers: authHeaders }),
        fetch('/api/admin/inventory', { headers: authHeaders }),
      ]);

      const [prodData, catData, invData] = await Promise.all([
        prodRes.json(),
        catRes.json(),
        invRes.json(),
      ]);

      if (Array.isArray(prodData.products)) setProducts(prodData.products);
      if (Array.isArray(catData.categories)) {
        setCategories(catData.categories);
        if (!pCategoryId && catData.categories[0]?.id) {
          setPCategoryId(catData.categories[0].id);
        }
      }
      if (Array.isArray(invData.inventory)) setInventory(invData.inventory);
      if (Array.isArray(invData.logs)) setInvLogs(invData.logs);
    } catch {
      setError('Failed to connect to admin endpoints.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadAdminData();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [accessToken]);

  const resetProductForm = () => {
    setEditingProductId(null);
    setPName('');
    setPSku('');
    setPCategoryId(categories[0]?.id || '');
    setPBrand('VexoKart');
    setPDescription('');
    setPKeywords('');
    setPHsn('');
    setPMrp('');
    setPSellingPrice('');
    setPGstRate('18');
    setPWeight('500');
    setPLength('20');
    setPBreadth('15');
    setPHeight('10');
    setPStock('10');
    setPLowThreshold('5');
    setPStatus('published');
    setPFeatured(false);
    setPFragile(false);
    setPImages([]);
    setPVariants([]);
    setFormMsg(null);
  };

  const openEditProduct = (prod: StorefrontProduct) => {
    setEditingProductId(prod.id);
    setPName(prod.name);
    setPSku(prod.sku);
    setPCategoryId(prod.category_id);
    setPBrand(prod.brand);
    setPDescription(prod.description || '');
    setPKeywords((prod.keywords || []).join(', '));
    setPHsn(prod.hsn_code || '');
    setPMrp(String(prod.mrp));
    setPSellingPrice(String(prod.selling_price));
    setPGstRate(String(prod.gst_rate));
    setPWeight(String(prod.weight_grams));
    setPLength(String(prod.length_cm));
    setPBreadth(String(prod.breadth_cm));
    setPHeight(String(prod.height_cm));
    setPStock(String(prod.stock_quantity));
    setPLowThreshold(String(prod.low_stock_threshold ?? 5));
    setPStatus(prod.status);
    setPFeatured(prod.is_featured);
    setPFragile(
      Boolean(prod.is_fragile) ||
        (prod.keywords || []).some((k) => k.trim().toLowerCase() === 'fragile')
    );
    setPImages(prod.images || []);
    setPVariants(prod.variants || []);
    setFormMsg(null);
    setShowProductForm(true);
  };

  const handleImageFileSelect = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files || []);
    e.target.value = '';
    if (files.length === 0) return;

    const remainingSlots = 10 - pImages.length;
    if (remainingSlots <= 0) {
      setFormMsg({ type: 'err', text: 'Maximum 10 images allowed per product.' });
      return;
    }

    setUploadingImage(true);
    setFormMsg(null);

    try {
      const toUpload = files.slice(0, remainingSlots);
      const uploaded: ProductImageItem[] = [];

      for (const file of toUpload) {
        if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type)) {
          setFormMsg({ type: 'err', text: `${file.name}: Only JPEG, PNG, and WebP images are supported.` });
          continue;
        }
        if (file.size > 5 * 1024 * 1024) {
          setFormMsg({ type: 'err', text: `${file.name}: File must be under 5 MB.` });
          continue;
        }

        const base64Data = await new Promise<string>((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve(String(reader.result || ''));
          reader.onerror = () => reject(new Error('Read failed'));
          reader.readAsDataURL(file);
        });

        const res = await fetch('/api/admin/upload-image', {
          method: 'POST',
          headers: authHeaders,
          body: JSON.stringify({
            filename: file.name,
            mimeType: file.type,
            base64Data,
          }),
        });

        const data = await res.json();
        if (!res.ok) {
          setFormMsg({ type: 'err', text: data.error || 'Image upload failed.' });
        } else if (data.url) {
          uploaded.push({
            image_url: data.url,
            alt_text: pName || file.name,
            sort_order: pImages.length + uploaded.length,
            is_primary: pImages.length === 0 && uploaded.length === 0,
          });
        }
      }

      if (uploaded.length > 0) {
        setPImages((prev) => [...prev, ...uploaded].slice(0, 10));
      }
    } catch {
      setFormMsg({ type: 'err', text: 'Failed to upload image.' });
    } finally {
      setUploadingImage(false);
    }
  };

  const handleSaveProduct = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingProduct(true);
    setFormMsg(null);

    try {
      const payload = {
        name: pName,
        sku: pSku,
        categoryId: pCategoryId,
        brand: pBrand,
        description: pDescription,
        keywords: pKeywords,
        hsnCode: pHsn,
        mrp: Number(pMrp),
        sellingPrice: Number(pSellingPrice),
        gstRate: Number(pGstRate),
        weightGrams: Number(pWeight),
        lengthCm: Number(pLength),
        breadthCm: Number(pBreadth),
        heightCm: Number(pHeight),
        stockQuantity: Number(pStock),
        lowStockThreshold: Number(pLowThreshold),
        status: pStatus,
        isFeatured: pFeatured,
        isFragile: pFragile,
        images: pImages,
        variants: pVariants,
      };

      const url = editingProductId
        ? `/api/admin/products/${editingProductId}`
        : '/api/admin/products';
      const method = editingProductId ? 'PATCH' : 'POST';

      const res = await fetch(url, {
        method,
        headers: authHeaders,
        body: JSON.stringify(payload),
      });
      const data = await res.json();
      if (!res.ok) {
        setFormMsg({ type: 'err', text: data.error || 'Unable to save product.' });
        return;
      }

      setShowProductForm(false);
      resetProductForm();
      await loadAdminData();
      onCatalogChanged();
    } catch {
      setFormMsg({ type: 'err', text: 'Network error while saving product.' });
    } finally {
      setSavingProduct(false);
    }
  };

  const handleDeleteProduct = async (id: string) => {
    const res = await fetch(`/api/admin/products/${id}`, {
      method: 'DELETE',
      headers: authHeaders,
    });
    const data = await res.json();
    if (!res.ok) {
      setError(data.error || 'Unable to delete product.');
      return;
    }
    await loadAdminData();
    onCatalogChanged();
  };

  const handleCreateCategory = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingCat(true);
    setError(null);
    try {
      const res = await fetch('/api/admin/categories', {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({
          name: catName,
          parentId: catParentId || null,
          description: catDesc,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error || 'Could not create category.');
      } else {
        setCatName('');
        setCatDesc('');
        setCatParentId('');
        await loadAdminData();
        onCatalogChanged();
      }
    } finally {
      setSavingCat(false);
    }
  };

  const handleAdjustInventory = async (inv: InventoryRecord, directDelta?: number) => {
    setError(null);
    const body =
      directDelta !== undefined
        ? { delta: directDelta, reason: directDelta > 0 ? 'Quick restock (+1)' : 'Quick deduction (-1)' }
        : {
            stockQuantity: Number(adjStockValue),
            lowStockThreshold: Number(adjThresholdValue),
            reason: adjReason,
          };

    const res = await fetch(`/api/admin/inventory/${inv.id}`, {
      method: 'PATCH',
      headers: authHeaders,
      body: JSON.stringify(body),
    });
    const data = await res.json();
    if (!res.ok) {
      setError(data.error || 'Failed to update inventory.');
      return;
    }
    setAdjustingId(null);
    await loadAdminData();
    onCatalogChanged();
  };

  const runRlsCheck = async () => {
    setError(null);
    const res = await fetch('/api/admin/rls-status', { headers: authHeaders });
    const data = await res.json();
    if (!res.ok) {
      setError(data.error || 'RLS verification failed.');
      return;
    }
    setRlsChecks(data.checks || []);
  };

  if (loading && products.length === 0) {
    return (
      <div className="max-w-7xl mx-auto px-4 py-10 text-sm text-zinc-500">
        Verifying Store Administrator session...
      </div>
    );
  }

  return (
    <div className="max-w-7xl mx-auto px-4 sm:px-6 py-6 sm:py-8 space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-5 border-b border-zinc-200">
        <div>
          <p className="text-xs font-semibold text-[#EA580C]">
            VexoKart Admin Console · {verifiedEmail}
          </p>
          <h1 className="font-display text-2xl sm:text-3xl font-bold text-[#18181B] mt-0.5">
            Catalog, Inventory &amp; Security
          </h1>
        </div>
        <button
          type="button"
          onClick={loadAdminData}
          className="min-h-[44px] px-4 rounded-xl border border-zinc-300 bg-white hover:bg-zinc-50 text-xs font-semibold inline-flex items-center gap-2 self-start cursor-pointer"
        >
          <RefreshCw className="w-4 h-4" />
          <span>Refresh Data</span>
        </button>
      </div>

      {error && (
        <div className="flex items-start gap-2.5 p-4 rounded-2xl bg-red-50 border border-red-200 text-xs sm:text-sm text-red-800">
          <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
          <span>{error}</span>
        </div>
      )}

      {/* Admin KPI Strip */}
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3 tabular-nums">
        {[
          { label: 'Total Products', value: stats.totalProducts },
          { label: 'Published', value: stats.publishedProducts },
          { label: 'Low Stock', value: stats.lowStockProducts },
          { label: 'Out of Stock', value: stats.outOfStockProducts },
          { label: 'Categories', value: stats.totalCategories },
          { label: 'Customers', value: stats.totalCustomers },
        ].map((kpi) => (
          <div key={kpi.label} className="bg-white rounded-2xl border border-zinc-200 p-4">
            <p className="text-xs text-zinc-500">{kpi.label}</p>
            <p className="font-display text-2xl font-extrabold text-[#18181B] mt-1">{kpi.value}</p>
          </div>
        ))}
      </div>

      {/* Section Tabs */}
      <div className="flex items-center gap-1.5 p-1 bg-zinc-200/70 rounded-xl overflow-x-auto">
        {(
          [
            { id: 'analytics', label: 'Analytics & BI', Icon: BarChart3 },
            { id: 'products', label: 'Products', Icon: Package },
            { id: 'inventory', label: 'Inventory', Icon: Boxes },
            { id: 'categories', label: 'Categories', Icon: FolderTree },
            { id: 'coupons', label: 'Coupons', Icon: Tag },
            { id: 'settings', label: 'Delivery & Pay', Icon: Settings },
            { id: 'orders', label: 'Orders & Shipping', Icon: ShoppingBag },
            { id: 'returns', label: 'Returns & Refunds', Icon: RotateCcw },
            { id: 'gst', label: 'GST & Invoices', Icon: FileSpreadsheet },
            { id: 'rls', label: 'RLS Check', Icon: ShieldCheck },
          ] as const
        ).map(({ id, label, Icon }) => (
          <button
            key={id}
            type="button"
            onClick={() => {
              setSection(id);
              if (id === 'rls' && rlsChecks.length === 0) runRlsCheck();
            }}
            className={`min-h-[44px] px-4 rounded-lg text-xs sm:text-sm font-semibold inline-flex items-center gap-2 whitespace-nowrap shrink-0 cursor-pointer transition-colors ${
              section === id ? 'bg-white text-[#18181B] shadow-sm' : 'text-zinc-600 hover:text-[#18181B]'
            }`}
          >
            <Icon className="w-4 h-4 text-[#EA580C]" />
            <span>{label}</span>
          </button>
        ))}
      </div>

      {/* SECTION: PRODUCTS */}
      {section === 'products' && (
        <div className="space-y-5">
          <div className="flex items-center justify-between gap-3">
            <h2 className="font-display text-lg font-bold text-[#18181B]">
              Product Catalog ({products.length})
            </h2>
            <button
              type="button"
              onClick={() => {
                if (showProductForm) {
                  setShowProductForm(false);
                  resetProductForm();
                } else {
                  resetProductForm();
                  setShowProductForm(true);
                }
              }}
              className="min-h-[44px] px-4 rounded-xl bg-[#F5C518] hover:bg-[#E0B000] text-[#18181B] text-xs sm:text-sm font-bold inline-flex items-center gap-1.5 cursor-pointer"
            >
              <Plus className="w-4 h-4" />
              <span>{showProductForm ? 'Cancel Form' : 'Add Product'}</span>
            </button>
          </div>

          {showProductForm && (
            <form
              onSubmit={handleSaveProduct}
              className="bg-white rounded-2xl border border-zinc-200 p-5 sm:p-6 space-y-5"
            >
              <h3 className="font-display text-base font-bold text-[#18181B]">
                {editingProductId ? 'Edit Product' : 'Create New Product'}
              </h3>

              {/* Images (Up to 10 via Supabase Storage) */}
              <div className="space-y-2.5">
                <div className="flex items-center justify-between">
                  <label className="text-xs font-semibold text-[#18181B]">
                    Product Images ({pImages.length}/10)
                  </label>
                  <label className="min-h-[40px] px-3.5 rounded-xl bg-[#18181B] text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer">
                    <Upload className="w-3.5 h-3.5" />
                    <span>{uploadingImage ? 'Uploading...' : 'Upload from Phone / Device'}</span>
                    <input
                      type="file"
                      accept="image/jpeg,image/png,image/webp"
                      multiple
                      disabled={uploadingImage || pImages.length >= 10}
                      onChange={handleImageFileSelect}
                      className="hidden"
                    />
                  </label>
                </div>

                {pImages.length > 0 && (
                  <div className="grid grid-cols-3 sm:grid-cols-5 gap-3">
                    {pImages.map((img, idx) => (
                      <div
                        key={`${img.image_url}-${idx}`}
                        className="relative rounded-xl border border-zinc-200 overflow-hidden bg-[#F4F3EE] aspect-square"
                      >
                        <img
                          src={img.image_url}
                          alt={img.alt_text || 'Product'}
                          referrerPolicy="no-referrer"
                          className="w-full h-full object-cover"
                        />
                        <div className="absolute inset-x-1 bottom-1 flex items-center justify-between gap-1">
                          <button
                            type="button"
                            onClick={() =>
                              setPImages((prev) =>
                                prev.map((item, i) => ({ ...item, is_primary: i === idx }))
                              )
                            }
                            className={`px-2 py-1 rounded-md text-[10px] font-bold cursor-pointer ${
                              img.is_primary
                                ? 'bg-[#F5C518] text-[#18181B]'
                                : 'bg-white/90 text-zinc-700'
                            }`}
                          >
                            {img.is_primary ? 'Primary' : 'Set Main'}
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              setPImages((prev) => prev.filter((_, i) => i !== idx))
                            }
                            className="p-1 rounded-md bg-white/90 text-red-600 cursor-pointer"
                            aria-label="Remove image"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
                <div>
                  <label className="block text-xs font-medium text-zinc-700 mb-1">Product Name *</label>
                  <input
                    type="text"
                    required
                    value={pName}
                    onChange={(e) => setPName(e.target.value)}
                    placeholder="Matte Ceramic Coffee Mug Set"
                    className="w-full min-h-[44px] px-3 rounded-xl border border-zinc-300 text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-zinc-700 mb-1">SKU *</label>
                  <input
                    type="text"
                    required
                    value={pSku}
                    onChange={(e) => setPSku(e.target.value.toUpperCase())}
                    placeholder="VK-MUG-001"
                    className="w-full min-h-[44px] px-3 rounded-xl border border-zinc-300 font-mono text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-zinc-700 mb-1">Category *</label>
                  <select
                    required
                    value={pCategoryId}
                    onChange={(e) => setPCategoryId(e.target.value)}
                    className="w-full min-h-[44px] px-3 rounded-xl border border-zinc-300 bg-white text-sm"
                  >
                    {categories.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-medium text-zinc-700 mb-1">Brand</label>
                  <input
                    type="text"
                    value={pBrand}
                    onChange={(e) => setPBrand(e.target.value)}
                    className="w-full min-h-[44px] px-3 rounded-xl border border-zinc-300 text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-zinc-700 mb-1">HSN Code</label>
                  <input
                    type="text"
                    value={pHsn}
                    onChange={(e) => setPHsn(e.target.value)}
                    placeholder="6912"
                    className="w-full min-h-[44px] px-3 rounded-xl border border-zinc-300 font-mono text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-zinc-700 mb-1">Status</label>
                  <select
                    value={pStatus}
                    onChange={(e) => setPStatus(e.target.value as ProductStatus)}
                    className="w-full min-h-[44px] px-3 rounded-xl border border-zinc-300 bg-white text-sm"
                  >
                    <option value="published">Published</option>
                    <option value="draft">Draft</option>
                    <option value="out_of_stock">Out of Stock</option>
                    <option value="disabled">Disabled</option>
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-medium text-zinc-700 mb-1">MRP (₹) *</label>
                  <input
                    type="number"
                    required
                    min="1"
                    step="0.01"
                    value={pMrp}
                    onChange={(e) => setPMrp(e.target.value)}
                    className="w-full min-h-[44px] px-3 rounded-xl border border-zinc-300 font-mono text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-zinc-700 mb-1">Selling Price (₹) *</label>
                  <input
                    type="number"
                    required
                    min="0"
                    step="0.01"
                    value={pSellingPrice}
                    onChange={(e) => setPSellingPrice(e.target.value)}
                    className="w-full min-h-[44px] px-3 rounded-xl border border-zinc-300 font-mono text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-zinc-700 mb-1">GST Rate (%)</label>
                  <input
                    type="number"
                    min="0"
                    max="28"
                    step="0.01"
                    value={pGstRate}
                    onChange={(e) => setPGstRate(e.target.value)}
                    className="w-full min-h-[44px] px-3 rounded-xl border border-zinc-300 font-mono text-sm"
                  />
                </div>

                {!editingProductId && (
                  <>
                    <div>
                      <label className="block text-xs font-medium text-zinc-700 mb-1">Initial Stock Qty</label>
                      <input
                        type="number"
                        min="0"
                        value={pStock}
                        onChange={(e) => setPStock(e.target.value)}
                        className="w-full min-h-[44px] px-3 rounded-xl border border-zinc-300 font-mono text-sm"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-zinc-700 mb-1">Low Stock Alert At</label>
                      <input
                        type="number"
                        min="0"
                        value={pLowThreshold}
                        onChange={(e) => setPLowThreshold(e.target.value)}
                        className="w-full min-h-[44px] px-3 rounded-xl border border-zinc-300 font-mono text-sm"
                      />
                    </div>
                  </>
                )}

                <div>
                  <label className="block text-xs font-medium text-zinc-700 mb-1">Weight (grams)</label>
                  <input
                    type="number"
                    min="1"
                    value={pWeight}
                    onChange={(e) => setPWeight(e.target.value)}
                    className="w-full min-h-[44px] px-3 rounded-xl border border-zinc-300 font-mono text-sm"
                  />
                </div>
              </div>

              <div className="grid grid-cols-3 gap-3">
                <div>
                  <label className="block text-xs font-medium text-zinc-700 mb-1">Length (cm)</label>
                  <input
                    type="number"
                    min="1"
                    step="0.1"
                    value={pLength}
                    onChange={(e) => setPLength(e.target.value)}
                    className="w-full min-h-[44px] px-3 rounded-xl border border-zinc-300 font-mono text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-zinc-700 mb-1">Breadth (cm)</label>
                  <input
                    type="number"
                    min="1"
                    step="0.1"
                    value={pBreadth}
                    onChange={(e) => setPBreadth(e.target.value)}
                    className="w-full min-h-[44px] px-3 rounded-xl border border-zinc-300 font-mono text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-zinc-700 mb-1">Height (cm)</label>
                  <input
                    type="number"
                    min="1"
                    step="0.1"
                    value={pHeight}
                    onChange={(e) => setPHeight(e.target.value)}
                    className="w-full min-h-[44px] px-3 rounded-xl border border-zinc-300 font-mono text-sm"
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-medium text-zinc-700 mb-1">
                  Description
                </label>
                <textarea
                  rows={3}
                  value={pDescription}
                  onChange={(e) => setPDescription(e.target.value)}
                  placeholder="Material, dimensions, care instructions..."
                  className="w-full p-3 rounded-xl border border-zinc-300 text-sm"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-zinc-700 mb-1">
                  Search Keywords (comma separated)
                </label>
                <input
                  type="text"
                  value={pKeywords}
                  onChange={(e) => setPKeywords(e.target.value)}
                  placeholder="ceramic mug, tea cup, gift set"
                  className="w-full min-h-[44px] px-3 rounded-xl border border-zinc-300 text-sm"
                />
              </div>

              {/* Variants */}
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold text-[#18181B]">
                    Product Variations ({pVariants.length})
                  </span>
                  <button
                    type="button"
                    onClick={() =>
                      setPVariants((prev) => [
                        ...prev,
                        {
                          variant_name: '',
                          sku: `${pSku || 'VK'}-V${prev.length + 1}`,
                          mrp: pMrp ? Number(pMrp) : null,
                          selling_price: pSellingPrice ? Number(pSellingPrice) : null,
                          attributes: {},
                          is_active: true,
                        },
                      ])
                    }
                    className="text-xs font-semibold text-[#EA580C] cursor-pointer"
                  >
                    + Add Variation
                  </button>
                </div>
                {pVariants.map((v, idx) => (
                  <div key={idx} className="grid grid-cols-1 sm:grid-cols-4 gap-2 p-3 rounded-xl bg-[#FAFAF8] border border-zinc-200">
                    <input
                      type="text"
                      value={v.variant_name}
                      onChange={(e) =>
                        setPVariants((prev) =>
                          prev.map((item, i) => (i === idx ? { ...item, variant_name: e.target.value } : item))
                        )
                      }
                      placeholder="e.g. Set of 4 / Terracotta"
                      className="min-h-[40px] px-3 rounded-lg border border-zinc-300 bg-white text-xs"
                    />
                    <input
                      type="text"
                      value={v.sku}
                      onChange={(e) =>
                        setPVariants((prev) =>
                          prev.map((item, i) => (i === idx ? { ...item, sku: e.target.value.toUpperCase() } : item))
                        )
                      }
                      placeholder="Variant SKU"
                      className="min-h-[40px] px-3 rounded-lg border border-zinc-300 bg-white font-mono text-xs"
                    />
                    <input
                      type="number"
                      value={v.selling_price ?? ''}
                      onChange={(e) =>
                        setPVariants((prev) =>
                          prev.map((item, i) =>
                            i === idx ? { ...item, selling_price: e.target.value ? Number(e.target.value) : null } : item
                          )
                        )
                      }
                      placeholder="Override Price (₹)"
                      className="min-h-[40px] px-3 rounded-lg border border-zinc-300 bg-white font-mono text-xs"
                    />
                    <button
                      type="button"
                      onClick={() => setPVariants((prev) => prev.filter((_, i) => i !== idx))}
                      className="min-h-[40px] px-3 rounded-lg border border-red-200 text-red-700 text-xs font-semibold cursor-pointer"
                    >
                      Remove
                    </button>
                  </div>
                ))}
              </div>

              <div className="flex flex-wrap items-center gap-6">
                <label className="flex items-center gap-2 text-sm text-[#18181B] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={pFeatured}
                    onChange={(e) => setPFeatured(e.target.checked)}
                    className="w-4 h-4 accent-[#18181B]"
                  />
                  <span>Feature this product on VexoKart Homepage</span>
                </label>

                <label className="flex items-center gap-2 text-sm text-[#18181B] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={pFragile}
                    onChange={(e) => setPFragile(e.target.checked)}
                    className="w-4 h-4 accent-[#18181B]"
                  />
                  <span>Mark as Fragile (Print FRAGILE warning &amp; icon on shipping labels)</span>
                </label>
              </div>

              {formMsg && (
                <p className={`text-xs ${formMsg.type === 'ok' ? 'text-emerald-700' : 'text-red-700'}`}>
                  {formMsg.text}
                </p>
              )}

              <button
                type="submit"
                disabled={savingProduct}
                className="w-full sm:w-auto min-h-[48px] px-6 rounded-xl bg-[#F5C518] hover:bg-[#E0B000] text-[#18181B] font-bold text-sm cursor-pointer"
              >
                {savingProduct
                  ? 'Saving...'
                  : editingProductId
                  ? 'Update Product'
                  : 'Create Product'}
              </button>
            </form>
          )}

          {products.length === 0 ? (
            <div className="bg-white rounded-2xl border border-zinc-200 p-8 text-center text-sm text-zinc-500">
              No products created yet. Tap <strong>Add Product</strong> above to upload images and publish your first VexoKart item.
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {products.map((prod) => (
                <div
                  key={prod.id}
                  className="bg-white rounded-2xl border border-zinc-200 p-4 flex items-start gap-4"
                >
                  <div className="w-20 h-20 rounded-xl bg-[#F4F3EE] overflow-hidden shrink-0 flex items-center justify-center">
                    {prod.primary_image_url ? (
                      <img
                        src={prod.primary_image_url}
                        alt={prod.name}
                        referrerPolicy="no-referrer"
                        className="w-full h-full object-cover"
                      />
                    ) : (
                      <Package className="w-6 h-6 text-zinc-400" />
                    )}
                  </div>
                  <div className="flex-1 min-w-0 space-y-1">
                    <div className="flex items-center gap-2 text-xs text-zinc-500">
                      <span className="font-mono">{prod.sku}</span>
                      <span aria-hidden="true">·</span>
                      <span className="capitalize font-semibold text-[#18181B]">{prod.status.replace('_', ' ')}</span>
                      {prod.is_featured && <Star className="w-3.5 h-3.5 fill-[#F5C518] text-[#F5C518]" />}
                    </div>
                    <h3 className="font-display text-sm font-bold text-[#18181B] truncate">
                      {prod.name}
                    </h3>
                    <p className="text-xs text-zinc-600 tabular-nums">
                      ₹{Number(prod.selling_price).toLocaleString('en-IN')} (MRP ₹{Number(prod.mrp).toLocaleString('en-IN')}) · Stock: {prod.stock_quantity}
                    </p>
                    <div className="flex items-center gap-2 pt-2">
                      <button
                        type="button"
                        onClick={() => openEditProduct(prod)}
                        className="min-h-[36px] px-3 rounded-lg border border-zinc-300 text-xs font-semibold inline-flex items-center gap-1 cursor-pointer"
                      >
                        <Edit3 className="w-3.5 h-3.5" />
                        <span>Edit</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => handleDeleteProduct(prod.id)}
                        className="min-h-[36px] px-3 rounded-lg border border-red-200 text-red-700 text-xs font-semibold inline-flex items-center gap-1 cursor-pointer"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                        <span>Delete</span>
                      </button>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* SECTION: INVENTORY */}
      {section === 'inventory' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          <div className="lg:col-span-7 space-y-3">
            <h2 className="font-display text-lg font-bold text-[#18181B]">Stock Control</h2>
            {inventory.length === 0 ? (
              <div className="bg-white rounded-2xl border border-zinc-200 p-6 text-sm text-zinc-500">
                Inventory rows are created automatically as you add products.
              </div>
            ) : (
              inventory.map((inv) => {
                const isLow = inv.stock_quantity > 0 && inv.stock_quantity <= inv.low_stock_threshold;
                const isOut = inv.stock_quantity === 0;
                const isEditing = adjustingId === inv.id;

                return (
                  <div key={inv.id} className="bg-white rounded-2xl border border-zinc-200 p-4 space-y-3">
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0">
                        <p className="font-mono text-xs text-zinc-500">{inv.product_sku}</p>
                        <h3 className="font-display text-sm font-bold text-[#18181B] truncate">
                          {inv.product_name}
                        </h3>
                        <p className="text-xs text-zinc-600 mt-0.5 tabular-nums">
                          Stock: <span className="font-bold text-[#18181B]">{inv.stock_quantity}</span>
                          {' · '}
                          Alert ≤ {inv.low_stock_threshold}
                          {isOut ? ' · Out of Stock' : isLow ? ' · Low Stock Alert' : ''}
                        </p>
                      </div>

                      <div className="flex items-center gap-1.5 shrink-0">
                        <button
                          type="button"
                          onClick={() => handleAdjustInventory(inv, -1)}
                          className="min-h-[40px] min-w-[40px] rounded-xl border border-zinc-300 font-bold text-sm cursor-pointer"
                        >
                          -1
                        </button>
                        <button
                          type="button"
                          onClick={() => handleAdjustInventory(inv, 1)}
                          className="min-h-[40px] min-w-[40px] rounded-xl border border-zinc-300 font-bold text-sm cursor-pointer"
                        >
                          +1
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setAdjustingId(isEditing ? null : inv.id);
                            setAdjStockValue(String(inv.stock_quantity));
                            setAdjThresholdValue(String(inv.low_stock_threshold));
                            setAdjReason('Manual stock adjustment');
                          }}
                          className="min-h-[40px] px-3 rounded-xl bg-[#18181B] text-white text-xs font-semibold cursor-pointer"
                        >
                          {isEditing ? 'Close' : 'Set'}
                        </button>
                      </div>
                    </div>

                    {isEditing && (
                      <div className="p-3 rounded-xl bg-[#FAFAF8] border border-zinc-200 grid grid-cols-1 sm:grid-cols-3 gap-2">
                        <input
                          type="number"
                          min="0"
                          value={adjStockValue}
                          onChange={(e) => setAdjStockValue(e.target.value)}
                          placeholder="New Stock Qty"
                          className="min-h-[40px] px-3 rounded-lg border border-zinc-300 bg-white font-mono text-xs"
                        />
                        <input
                          type="number"
                          min="0"
                          value={adjThresholdValue}
                          onChange={(e) => setAdjThresholdValue(e.target.value)}
                          placeholder="Alert Threshold"
                          className="min-h-[40px] px-3 rounded-lg border border-zinc-300 bg-white font-mono text-xs"
                        />
                        <input
                          type="text"
                          value={adjReason}
                          onChange={(e) => setAdjReason(e.target.value)}
                          placeholder="Reason"
                          className="min-h-[40px] px-3 rounded-lg border border-zinc-300 bg-white text-xs sm:col-span-2"
                        />
                        <button
                          type="button"
                          onClick={() => handleAdjustInventory(inv)}
                          className="min-h-[40px] px-4 rounded-lg bg-[#F5C518] text-[#18181B] text-xs font-bold cursor-pointer"
                        >
                          Apply Stock
                        </button>
                      </div>
                    )}
                  </div>
                );
              })
            )}
          </div>

          <div className="lg:col-span-5 space-y-3">
            <h2 className="font-display text-lg font-bold text-[#18181B]">Stock Adjustment History</h2>
            <div className="bg-white rounded-2xl border border-zinc-200 divide-y divide-zinc-100">
              {invLogs.length === 0 ? (
                <p className="p-5 text-xs text-zinc-500">No stock adjustments recorded yet.</p>
              ) : (
                invLogs.map((log) => (
                  <div key={log.id} className="p-4 text-xs space-y-1">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-semibold text-[#18181B]">
                        {log.details?.product_name || 'Inventory Update'}
                      </span>
                      <span className="font-mono text-zinc-500">
                        {log.details?.previous_stock} → {log.details?.new_stock}
                      </span>
                    </div>
                    <p className="text-zinc-600">
                      {log.details?.reason || log.action} · {new Date(log.created_at).toLocaleString('en-IN')}
                    </p>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      )}

      {/* SECTION: CATEGORIES */}
      {section === 'categories' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          <form
            onSubmit={handleCreateCategory}
            className="lg:col-span-5 bg-white rounded-2xl border border-zinc-200 p-5 space-y-4 self-start"
          >
            <h2 className="font-display text-lg font-bold text-[#18181B]">
              Add Category or Subcategory
            </h2>
            <div>
              <label className="block text-xs font-medium text-zinc-700 mb-1">Category Name *</label>
              <input
                type="text"
                required
                value={catName}
                onChange={(e) => setCatName(e.target.value)}
                placeholder="e.g. Copper Bottles"
                className="w-full min-h-[44px] px-3 rounded-xl border border-zinc-300 text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-zinc-700 mb-1">
                Parent Category (Optional — creates Subcategory)
              </label>
              <select
                value={catParentId}
                onChange={(e) => setCatParentId(e.target.value)}
                className="w-full min-h-[44px] px-3 rounded-xl border border-zinc-300 bg-white text-sm"
              >
                <option value="">None (Top-Level Category)</option>
                {categories
                  .filter((c) => !c.parent_id)
                  .map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
              </select>
            </div>
            <div>
              <label className="block text-xs font-medium text-zinc-700 mb-1">Description</label>
              <textarea
                rows={2}
                value={catDesc}
                onChange={(e) => setCatDesc(e.target.value)}
                className="w-full p-3 rounded-xl border border-zinc-300 text-sm"
              />
            </div>
            <button
              type="submit"
              disabled={savingCat}
              className="w-full min-h-[44px] rounded-xl bg-[#F5C518] hover:bg-[#E0B000] text-[#18181B] font-bold text-sm cursor-pointer"
            >
              {savingCat ? 'Creating...' : 'Create Category'}
            </button>
          </form>

          <div className="lg:col-span-7 bg-white rounded-2xl border border-zinc-200 divide-y divide-zinc-100">
            {categories.map((cat) => {
              const parent = cat.parent_id
                ? categories.find((p) => p.id === cat.parent_id)
                : null;
              return (
                <div key={cat.id} className="p-4 flex items-center justify-between gap-3">
                  <div>
                    <p className="font-display text-sm font-bold text-[#18181B]">
                      {parent ? `${parent.name} → ${cat.name}` : cat.name}
                    </p>
                    <p className="text-xs text-zinc-500 font-mono">{cat.slug}</p>
                  </div>
                  <span className="text-xs font-semibold text-zinc-600">
                    {cat.is_active ? 'Active' : 'Hidden'}
                  </span>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* SECTION: RLS & STORAGE VERIFICATION */}
      {section === 'rls' && (
        <div className="space-y-4">
          <div className="flex items-center justify-between gap-4">
            <div>
              <h2 className="font-display text-lg font-bold text-[#18181B]">
                Live Row Level Security &amp; Storage Verification
              </h2>
              <p className="text-xs text-zinc-600">
                Tests real Supabase policies against anonymous callers, admin permissions, and storage buckets.
              </p>
            </div>
            <button
              type="button"
              onClick={runRlsCheck}
              className="min-h-[44px] px-4 rounded-xl bg-[#18181B] text-white text-xs font-semibold cursor-pointer"
            >
              Re-Run Checks
            </button>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {rlsChecks.map((check) => (
              <div
                key={check.name}
                className="bg-white rounded-2xl border border-zinc-200 p-4 flex items-start gap-3"
              >
                {check.passed ? (
                  <CheckCircle2 className="w-5 h-5 text-emerald-700 shrink-0 mt-0.5" />
                ) : (
                  <AlertCircle className="w-5 h-5 text-[#EA580C] shrink-0 mt-0.5" />
                )}
                <div>
                  <h3 className="text-sm font-bold text-[#18181B]">{check.name}</h3>
                  <p className="text-xs text-zinc-600 mt-1">{check.detail}</p>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
      {/* SECTION: COUPONS / SETTINGS */}
      {(section === 'coupons' || section === 'settings') && (
        <AdminCouponsAndSettings
          accessToken={accessToken}
          mode={section}
          onSettingsChanged={onCatalogChanged}
        />
      )}

      {/* SECTION: MEESHO-STYLE ORDERS & SHIPROCKET SHIPPING */}
      {section === 'orders' && (
        <AdminShippingConsole
          accessToken={accessToken}
          onOrdersUpdated={loadAdminData}
        />
      )}

      {/* SECTION: GST & INVOICE MANAGEMENT */}
      {section === 'gst' && (
        <AdminGstInvoices
          accessToken={accessToken}
          onUpdated={loadAdminData}
        />
      )}

      {/* SECTION: RETURNS, CANCELLATIONS & REFUNDS */}
      {section === 'returns' && (
        <AdminReturnsAndRefunds
          accessToken={accessToken}
          onUpdated={loadAdminData}
        />
      )}

      {/* SECTION: ADVANCED ANALYTICS & BUSINESS INTELLIGENCE */}
      {section === 'analytics' && (
        <AdminAnalyticsDashboard
          accessToken={accessToken}
        />
      )}
    </div>
  );
};

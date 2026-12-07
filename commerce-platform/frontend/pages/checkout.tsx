import { useEffect, useMemo, useState } from "react";
import {
  AlertCircle,
  ArrowLeft,
  ArrowRight,
  Check,
  CheckCircle2,
  Clock3,
  CreditCard,
  LoaderCircle,
  MapPin,
  PackageCheck,
  QrCode,
  RefreshCw,
  ShieldCheck,
  Smartphone,
  Truck,
  XCircle,
} from "lucide-react";
import QRCode from "qrcode";
import { Link, useNavigate, useParams } from "react-router-dom";
import { Breadcrumbs } from "../components";
import {
  checkoutRegions,
  getCheckoutAddressErrors,
  getCitiesForProvince,
  getDistrictsForCity,
  type CheckoutAddressField,
} from "../lib/checkout";
import { api } from "../lib/api";
import { money } from "../lib/catalog";
import { createId } from "../../../contracts/id";
import { useStore } from "../store/AppStore";
import { useCatalog } from "../store/CatalogStore";
import type { CartQuote, Order, PaymentMethod, PaymentSession } from "../../../contracts/types";
import { getOrderStatusMeta } from "./orders";

function useTitle(title: string) {
  useEffect(() => {
    document.title = title + " · TraceCart";
  }, [title]);
}

const deliveryPrices = {
  standard: 0,
  "next-day": 1800,
  scheduled: 2600,
  pickup: 0,
};

export function CheckoutPage() {
  useTitle("游客结算");
  const navigate = useNavigate();
  const { getProductById, getVariant } = useCatalog();
  const { cart, cartSubtotal, checkout, updateCheckout, refreshCart } = useStore();
  const selected = cart.filter((item) => item.selected);
  const [step, setStep] = useState(1);
  const [couponStatus, setCouponStatus] = useState<"idle" | "valid" | "invalid">("idle");
  const [assignedCoupons, setAssignedCoupons] = useState<Array<{ id: string; amount: number }>>([]);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");
  const [addressSubmitted, setAddressSubmitted] = useState(false);
  const [addressTouched, setAddressTouched] = useState<Partial<Record<CheckoutAddressField, boolean>>>({});
  useEffect(() => {
    let active = true;
    api.coupons().then(({ coupons }) => { if (active) setAssignedCoupons(coupons); }).catch(() => undefined);
    return () => { active = false; };
  }, []);
  const chosenCoupon = assignedCoupons.find((item) => item.id === checkout.couponCode);
  const fallbackDiscount = chosenCoupon?.amount ?? (cartSubtotal >= 50000 ? 4000 : couponStatus === "valid" ? 3000 : 0);
  const fallbackQuote: CartQuote = {
    subtotal: cartSubtotal,
    discount: fallbackDiscount,
    shipping: deliveryPrices[checkout.deliveryMethod],
    total: Math.max(0, cartSubtotal - fallbackDiscount
      + deliveryPrices[checkout.deliveryMethod] + (checkout.giftWrap ? 1200 : 0)),
  };
  const [serverQuote, setServerQuote] = useState<CartQuote | null>(null);
  const quote = serverQuote ?? fallbackQuote;
  const discount = quote.discount;
  const shipping = quote.shipping;
  const payableTotal = quote.total;
  const effectiveCheckout = {
    ...checkout,
    couponCode: assignedCoupons.length ? chosenCoupon?.id ?? "" : couponStatus === "valid" ? checkout.couponCode : "",
  };
  const quoteKey = JSON.stringify([
    selected.map((item) => [item.id, item.quantity, item.selected]),
    effectiveCheckout.deliveryMethod,
    effectiveCheckout.couponCode,
    effectiveCheckout.giftWrap,
  ]);

  useEffect(() => {
    let active = true;
    api.checkoutQuote(effectiveCheckout).then((response) => {
      if (active) setServerQuote(response.quote);
    }).catch(() => {
      if (active) setServerQuote(null);
    });
    return () => { active = false; };
  }, [quoteKey]);

  const addressErrors = useMemo(() => getCheckoutAddressErrors(checkout.address), [checkout.address]);
  const addressValid = Object.keys(addressErrors).length === 0;
  const cityOptions = getCitiesForProvince(checkout.address.province);
  const districtOptions = getDistrictsForCity(checkout.address.province, checkout.address.city);

  function updateAddress(field: CheckoutAddressField, value: string) {
    const address = { ...checkout.address, [field]: value };
    if (field === "province") {
      address.city = "";
      address.district = "";
      setAddressTouched((current) => ({ ...current, province: true, city: false, district: false }));
    } else if (field === "city") {
      address.district = "";
      setAddressTouched((current) => ({ ...current, city: true, district: false }));
    }
    updateCheckout({ address });
  }

  function touchAddress(field: CheckoutAddressField) {
    setAddressTouched((current) => ({ ...current, [field]: true }));
  }

  function visibleAddressError(field: CheckoutAddressField) {
    return addressSubmitted || addressTouched[field] ? addressErrors[field] : undefined;
  }

  function continueToDelivery() {
    setAddressSubmitted(true);
    if (!addressValid) {
      const firstInvalid = Object.keys(addressErrors)[0] as CheckoutAddressField | undefined;
      if (firstInvalid) {
        window.requestAnimationFrame(() => {
          document.querySelector<HTMLElement>(`[data-address-field="${firstInvalid}"]`)?.focus();
        });
      }
      
      return;
    }
    setStep(2);
    
  }

  function applyCoupon() {
    setCouponStatus(checkout.couponCode.toUpperCase() === "TRACE30" ? "valid" : "invalid");
    
  }

  async function placeOrder() {
    if (!selected.length) {
      setError("购物车中没有已选择的商品。");
      return;
    }
    setSubmitting(true);
    setError("");
    try {
      const order = await api.createOrder({
        items: selected,
        quote,
        checkout: effectiveCheckout,
        idempotencyKey: createId(),
      });
      const payment = await api.createPayment(order.id, "qr");
      
      refreshCart();
      navigate("/payment/" + payment.id, { state: { orderToken: order.token } });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "创建订单失败，请重试。");
      
    } finally {
      setSubmitting(false);
    }
  }

  if (!selected.length && !submitting) {
    return <div className="container empty-state page-404"><PackageCheck size={52} /><h1>没有可结算的商品</h1><p>请先将商品加入购物车并选中。</p><Link className="button button--primary" to="/search">继续购物</Link></div>;
  }

  return (
    <div className="container checkout-page">
      <Breadcrumbs items={[{ label: "购物车", to: "/cart" }, { label: "游客结算" }]} />
      <div className="checkout-header">
        <div><span className="eyebrow">SECURE CHECKOUT</span><h1>游客结算</h1><p>填写配送信息，无需注册账号即可完成购买。</p></div>
        <div className="checkout-steps">
          {["配送信息", "配送方式", "优惠选项", "确认订单"].map((label, index) => (
            <button key={label} className={step === index + 1 ? "active" : step > index + 1 ? "done" : ""} onClick={() => index + 1 < step && setStep(index + 1)}>
              <span>{step > index + 1 ? <Check size={14} /> : index + 1}</span><em>{label}</em>
            </button>
          ))}
        </div>
      </div>

      <div className="checkout-layout">
        <section className="checkout-panel">
          {step === 1 && (
            <div className="checkout-section">
              <div className="checkout-section__title"><div><span className="eyebrow">STEP 01</span><h2>配送信息</h2></div></div>
              <div className="notice notice--info"><ShieldCheck size={18} /><span><strong>隐私保护</strong>您的联系方式仅用于订单配送和必要的售后服务。</span></div>
              {addressSubmitted && !addressValid && (
                <div className="notice notice--error checkout-address-error" role="alert">
                  <AlertCircle size={18} /><span><strong>配送信息尚未填写完整</strong>请检查下方标红字段后再继续。</span>
                </div>
              )}
              <div className="form-grid" data-private>
                <label className={visibleAddressError("recipient") ? "field-invalid" : undefined}>
                  <span>收货人 *</span>
                  <input data-address-field="recipient" value={checkout.address.recipient} onChange={(event) => updateAddress("recipient", event.target.value)} onBlur={() => touchAddress("recipient")} placeholder="请输入收货人姓名" aria-invalid={Boolean(visibleAddressError("recipient"))} aria-describedby="recipient-error" />
                  {visibleAddressError("recipient") && <small className="form-field-error" id="recipient-error"><AlertCircle size={13} />{visibleAddressError("recipient")}</small>}
                </label>
                <label className={visibleAddressError("phone") ? "field-invalid" : undefined}>
                  <span>手机号 *</span>
                  <input data-address-field="phone" type="tel" inputMode="numeric" maxLength={11} value={checkout.address.phone} onChange={(event) => updateAddress("phone", event.target.value)} onBlur={() => touchAddress("phone")} placeholder="请输入 11 位手机号" aria-invalid={Boolean(visibleAddressError("phone"))} aria-describedby="phone-error" />
                  {visibleAddressError("phone") && <small className="form-field-error" id="phone-error"><AlertCircle size={13} />{visibleAddressError("phone")}</small>}
                </label>
                <label className={visibleAddressError("province") ? "field-invalid" : undefined}>
                  <span>省份 *</span>
                  <select data-address-field="province" value={checkout.address.province} onChange={(event) => updateAddress("province", event.target.value)} onBlur={() => touchAddress("province")} aria-invalid={Boolean(visibleAddressError("province"))} aria-describedby="province-error">
                    <option value="">请选择省份</option>
                    {checkoutRegions.map((region) => <option key={region.province} value={region.province}>{region.province}</option>)}
                  </select>
                  {visibleAddressError("province") && <small className="form-field-error" id="province-error"><AlertCircle size={13} />{visibleAddressError("province")}</small>}
                </label>
                <label className={visibleAddressError("city") ? "field-invalid" : undefined}>
                  <span>城市 *</span>
                  <select data-address-field="city" value={checkout.address.city} disabled={!checkout.address.province} onChange={(event) => updateAddress("city", event.target.value)} onBlur={() => touchAddress("city")} aria-invalid={Boolean(visibleAddressError("city"))} aria-describedby="city-error">
                    <option value="">{checkout.address.province ? "请选择城市" : "请先选择省份"}</option>
                    {cityOptions.map((city) => <option key={city} value={city}>{city}</option>)}
                  </select>
                  {visibleAddressError("city") && <small className="form-field-error" id="city-error"><AlertCircle size={13} />{visibleAddressError("city")}</small>}
                </label>
                <label className={visibleAddressError("district") ? "field-invalid" : undefined}>
                  <span>区县 *</span>
                  <select data-address-field="district" value={checkout.address.district} disabled={!checkout.address.city || !cityOptions.includes(checkout.address.city)} onChange={(event) => updateAddress("district", event.target.value)} onBlur={() => touchAddress("district")} aria-invalid={Boolean(visibleAddressError("district"))} aria-describedby="district-error">
                    <option value="">{checkout.address.city ? "请选择区县" : "请先选择城市"}</option>
                    {districtOptions.map((district) => <option key={district} value={district}>{district}</option>)}
                  </select>
                  {visibleAddressError("district") && <small className="form-field-error" id="district-error"><AlertCircle size={13} />{visibleAddressError("district")}</small>}
                </label>
                <label className={`full ${visibleAddressError("detail") ? "field-invalid" : ""}`}>
                  <span>详细地址 *</span>
                  <textarea data-address-field="detail" value={checkout.address.detail} onChange={(event) => updateAddress("detail", event.target.value)} onBlur={() => touchAddress("detail")} placeholder="街道、楼栋、门牌号" aria-invalid={Boolean(visibleAddressError("detail"))} aria-describedby="detail-error" />
                  {visibleAddressError("detail") && <small className="form-field-error" id="detail-error"><AlertCircle size={13} />{visibleAddressError("detail")}</small>}
                </label>
              </div>
              <div className="step-actions"><Link className="button button--ghost" to="/cart"><ArrowLeft size={17} />返回购物车</Link><button className="button button--primary" onClick={continueToDelivery}>选择配送方式<ArrowRight size={17} /></button></div>
            </div>
          )}

          {step === 2 && (
            <div className="checkout-section">
              <div className="checkout-section__title"><div><span className="eyebrow">STEP 02</span><h2>配送方式</h2></div></div>
              <div className="delivery-options">
                {[
                  ["standard", "标准配送", "预计 2–3 个工作日", "免费", Truck],
                  ["next-day", "次日达", "明日 18:00 前送达", money(1800), Clock3],
                  ["scheduled", "预约配送", "选择希望送达的时间段", money(2600), MapPin],
                  ["pickup", "到店自提", "广州天河体验点", "免费", PackageCheck],
                ].map(([value, title, description, price, Icon]) => (
                  <label className={checkout.deliveryMethod === value ? "selected" : ""} key={String(value)}>
                    <input type="radio" name="delivery" checked={checkout.deliveryMethod === value} onChange={() => updateCheckout({ deliveryMethod: value as typeof checkout.deliveryMethod })} />
                    {typeof Icon !== "string" && <Icon size={23} />}
                    <span><strong>{String(title)}</strong><small>{String(description)}</small></span><em>{String(price)}</em>
                  </label>
                ))}
              </div>
              <div className="step-actions"><button className="button button--ghost" onClick={() => setStep(1)}><ArrowLeft size={17} />上一步</button><button className="button button--primary" onClick={() => { setStep(3);  }}>优惠与选项<ArrowRight size={17} /></button></div>
            </div>
          )}

          {step === 3 && (
            <div className="checkout-section">
              <div className="checkout-section__title"><div><span className="eyebrow">STEP 03</span><h2>优惠与其他选项</h2></div></div>
              <div className="coupon-box">
                {assignedCoupons.length ? (
                  <div><strong>可用优惠券</strong><div className="coupon-options">
                    {assignedCoupons.map((coupon) => <label key={coupon.id}>
                      <input type="radio" name="assigned-coupon" checked={checkout.couponCode === coupon.id}
                        onChange={() => { updateCheckout({ couponCode: coupon.id });  }} />
                      <span>优惠 {money(coupon.amount)}</span>
                    </label>)}
                  </div></div>
                ) : (
                  <><label><span>优惠码</span><div><input value={checkout.couponCode} onChange={(event) => { updateCheckout({ couponCode: event.target.value }); setCouponStatus("idle"); }} placeholder="试试 TRACE30" /><button className="button button--dark" onClick={applyCoupon}>应用</button></div></label>
                  {couponStatus === "valid" && <p className="field-success"><CheckCircle2 size={16} />优惠码有效，已减免 {money(3000)}</p>}
                  {couponStatus === "invalid" && <p className="field-error"><AlertCircle size={16} />优惠码不存在或不适用于当前商品</p>}</>
                )}
              </div>
              <div className="option-list">
                <label><input type="checkbox" checked={checkout.giftWrap} onChange={(event) => updateCheckout({ giftWrap: event.target.checked })} /><span><strong>礼品包装</strong><small>使用可回收包装纸与祝福卡片</small></span><em>{money(1200)}</em></label>
                <label><input type="checkbox" checked={checkout.invoice} onChange={(event) => updateCheckout({ invoice: event.target.checked })} /><span><strong>需要发票</strong><small>订单完成后可申请电子普通发票</small></span><em>免费</em></label>
              </div>
              <label className="note-field" data-private><span>订单备注</span><textarea value={checkout.note} onChange={(event) => updateCheckout({ note: event.target.value })} placeholder="选填，可填写配送时间等要求" /></label>
              <div className="step-actions"><button className="button button--ghost" onClick={() => setStep(2)}><ArrowLeft size={17} />上一步</button><button className="button button--primary" onClick={() => { setStep(4);  }}>确认订单<ArrowRight size={17} /></button></div>
            </div>
          )}

          {step === 4 && (
            <div className="checkout-section">
              <div className="checkout-section__title"><div><span className="eyebrow">STEP 04</span><h2>确认订单</h2></div></div>
              <div className="review-block"><div><strong>配送信息</strong><button onClick={() => setStep(1)}>修改</button></div><p>{checkout.address.recipient} · {checkout.address.phone}</p><span>{checkout.address.province} {checkout.address.city} {checkout.address.district} {checkout.address.detail}</span></div>
              <div className="review-block"><div><strong>配送方式</strong><button onClick={() => setStep(2)}>修改</button></div><p>{{ standard: "标准配送", "next-day": "次日达", scheduled: "预约配送", pickup: "到店自提" }[checkout.deliveryMethod]}</p></div>
              <div className="checkout-products">{selected.map((item) => { const product = getProductById(item.productId); if (!product) return null; const variant = getVariant(product, item.variantId); return <div key={item.id}><img src={variant.image ?? product.images[0]} alt="" /><span><strong>{product.title}</strong><small>{Object.values(variant.attributes).join(" · ")} · 数量 {item.quantity}</small></span><em>{money(variant.price * item.quantity)}</em></div>; })}</div>
              {error && <div className="notice notice--error"><AlertCircle size={18} /><span>{error}</span></div>}
              <div className="step-actions"><button className="button button--ghost" onClick={() => setStep(3)} disabled={submitting}><ArrowLeft size={17} />上一步</button><button className="button button--primary button--large" onClick={placeOrder} disabled={submitting}>{submitting ? <><LoaderCircle className="spin" size={18} />正在创建订单</> : <>提交订单并支付<ArrowRight size={17} /></>}</button></div>
            </div>
          )}
        </section>

        <aside className="checkout-summary">
          <span className="eyebrow">ORDER SUMMARY</span><h2>订单摘要</h2>
          <div className="checkout-summary__items">{selected.slice(0, 3).map((item) => { const product = getProductById(item.productId); if (!product) return null; return <span key={item.id}><img src={product.images[0]} alt="" /><em>{item.quantity}</em></span>; })}{selected.length > 3 && <strong>+{selected.length - 3}</strong>}</div>
          <div><span>商品小计</span><strong>{money(quote.subtotal)}</strong></div>
          <div><span>优惠</span><strong className="discount">-{money(discount)}</strong></div>
          <div><span>配送</span><strong>{shipping ? money(shipping) : "免费"}</strong></div>
          {checkout.giftWrap && <div><span>礼品包装</span><strong>{money(1200)}</strong></div>}
          <div className="summary-total"><span>应付金额</span><strong>{money(payableTotal)}</strong></div>
          <p><ShieldCheck size={15} />结算与支付信息全程加密保护</p>
        </aside>
      </div>
    </div>
  );
}

export function PaymentPage() {
  const { paymentId } = useParams();
  const navigate = useNavigate();
  const [payment, setPayment] = useState<PaymentSession | null>(null);
  const [order, setOrder] = useState<Order | null>(null);
  const [qrUrl, setQrUrl] = useState("");
  const [error, setError] = useState("");
  const [methodError, setMethodError] = useState("");
  const [remaining, setRemaining] = useState(120);
  useTitle("支付中心");

  useEffect(() => {
    if (!paymentId) return;
    let active = true;
    const load = async () => {
      try {
        const next = await api.getPayment(paymentId);
        if (!active) return;
        setPayment(next);
        if (!order) setOrder(await api.getOrder(next.orderId));
        const seconds = Math.max(0, Math.floor((new Date(next.expiresAt).getTime() - Date.now()) / 1000));
        setRemaining(seconds);
        if (next.status === "succeeded" || next.status === "failed" || next.status === "expired") {
          navigate("/payment/result/" + next.id, { replace: true });
        }
      } catch (cause) {
        if (active) setError(cause instanceof Error ? cause.message : "无法查询支付状态");
      }
    };
    void load();
    const timer = window.setInterval(load, 1800);
    return () => { active = false; window.clearInterval(timer); };
  }, [paymentId, navigate]);

  useEffect(() => {
    if (!payment) return;
    const confirmUrl = window.location.origin + "/payment/confirm/" + payment.id;
    QRCode.toDataURL(confirmUrl, { width: 260, margin: 1, color: { dark: "#102a43", light: "#ffffff" } }).then(setQrUrl);
  }, [payment?.id]);

  async function changeMethod(method: PaymentMethod) {
    if (!order) return;
    setMethodError("");
    try {
      const next = await api.createPayment(order.id, method);
      const path = next.status === "succeeded" ? "/payment/result/" : next.method === "redirect"
        ? "/payment/redirect/" : next.method === "quick-card" ? "/payment/confirm/" : "/payment/";
      navigate(path + next.id, { replace: true });
    } catch (cause) {
      setMethodError(cause instanceof Error ? cause.message : "切换支付方式失败，请重新选择");
    }
  }

  if (error) return <PaymentError message={error} onRetry={() => window.location.reload()} />;
  if (!payment || !order) return <PaymentLoading />;

  return (
    <div className="payment-page">
      <div className="payment-topbar"><Link to="/"><span className="brand__mark">T</span><strong>TraceCart Pay</strong></Link><span><ShieldCheck size={17} />安全支付 · 信息加密保护</span></div>
      <div className="payment-shell">
        <div className="payment-order-head"><div><span>订单号 {order.id}</span><small>请在倒计时结束前完成支付</small></div><div><span>应付金额</span><strong>{money(payment.amount)}</strong></div></div>
        <div className="payment-layout">
          <aside className="payment-methods">
            <h3>选择支付方式</h3>
            <button className={payment.method === "qr" ? "active" : ""} onClick={() => changeMethod("qr")}><QrCode size={21} /><span><strong>扫码支付</strong><small>使用手机打开确认页</small></span><Check size={16} /></button>
            <button onClick={() => changeMethod("redirect")}><Smartphone size={21} /><span><strong>跳转支付</strong><small>前往 QuickPay 收银台</small></span></button>
            <button onClick={() => changeMethod("quick-card")}><CreditCard size={21} /><span><strong>快捷卡支付</strong><small>使用已绑定的银行卡</small></span></button>
            {methodError && <p className="notice notice--error" role="alert">{methodError}</p>}
          </aside>
          <section className="qr-panel">
            <span className="eyebrow">SCAN TO PAY</span><h1>扫描二维码完成支付</h1>
            <p>使用手机扫描二维码，或在本机继续完成付款。</p>
            <div className="qr-box">{qrUrl ? <img src={qrUrl} alt="支付二维码" /> : <LoaderCircle className="spin" />}{payment.status === "expired" && <div className="qr-expired">二维码已过期</div>}</div>
            <div className="countdown"><Clock3 size={17} />剩余 {String(Math.floor(remaining / 60)).padStart(2, "0")}:{String(remaining % 60).padStart(2, "0")}</div>
            <Link className="button button--dark" to={"/payment/confirm/" + payment.id}>在本机继续支付</Link>
            <div className="payment-waiting"><span className="pulse-dot" /><span><strong>等待支付确认</strong><small>页面会自动更新，无需手动刷新</small></span></div>
          </section>
        </div>
      </div>
    </div>
  );
}

export function PaymentConfirmPage() {
  const { paymentId } = useParams();
  const [payment, setPayment] = useState<PaymentSession | null>(null);
  const [processing, setProcessing] = useState(false);
  const [message, setMessage] = useState("");
  useTitle("确认支付");

  useEffect(() => { if (paymentId) api.getPayment(paymentId).then(setPayment).catch(() => setMessage("支付会话不存在或已失效")); }, [paymentId]);

  async function confirm() {
    if (!paymentId) return;
    setProcessing(true);
    try {
      const next = await api.confirmPayment(paymentId);
      setPayment(next);
      
      setMessage(next.status === "succeeded" ? "支付成功，可以返回原设备。" : "本次支付未成功，请返回原设备查看详情。");
    } catch (cause) {
      setMessage(cause instanceof Error ? cause.message : "确认失败");
    } finally {
      setProcessing(false);
    }
  }

  return (
    <div className="companion-page">
      <div className="companion-card">
        <span className="brand__mark">T</span><span className="eyebrow">TRACECART PAY</span><h1>确认支付</h1>
        {payment && <><div className="companion-amount"><span>支付金额</span><strong>{money(payment.amount)}</strong></div><p>订单 {payment.orderId}</p></>}
        <div className="notice notice--info"><ShieldCheck size={18} /><span>请核对订单金额，确认后将返回订单结果页。</span></div>
        {message ? <div className={payment?.status === "succeeded" ? "result-inline success" : "result-inline error"}>{payment?.status === "succeeded" ? <CheckCircle2 /> : <XCircle />}<strong>{message}</strong></div> : <button className="button button--primary button--full button--large" onClick={confirm} disabled={!payment || processing}>{processing ? <><LoaderCircle className="spin" />支付中</> : "确认支付"}</button>}
        {message && payment && <Link className="button button--ghost button--full" to={"/order/" + payment.orderId}>返回订单</Link>}
      </div>
    </div>
  );
}

export function RedirectPaymentPage() {
  const { paymentId } = useParams();
  const navigate = useNavigate();
  const [payment, setPayment] = useState<PaymentSession | null>(null);
  const [processing, setProcessing] = useState(false);
  useTitle("QuickPay 收银台");
  useEffect(() => { if (paymentId) api.getPayment(paymentId).then(setPayment); }, [paymentId]);

  async function finish(confirm: boolean) {
    if (!paymentId) return;
    setProcessing(true);
    try {
      const next = confirm ? await api.confirmPayment(paymentId) : await api.cancelPayment(paymentId);
      
      navigate("/payment/result/" + next.id);
    } finally {
      setProcessing(false);
    }
  }

  return (
    <div className="redirect-pay">
      <header><strong>QUICK<span>PAY</span></strong><em>快捷安全收银台</em></header>
      <main>
        <div className="redirect-merchant"><span className="brand__mark">T</span><div><small>商户</small><strong>TraceCart Store</strong></div></div>
        <div className="redirect-amount"><span>应付金额</span><strong>{payment ? money(payment.amount) : "—"}</strong><small>订单 {payment?.orderId ?? "加载中"}</small></div>
        <div className="payment-account"><div><span>支付方式</span><strong>QuickPay</strong></div><em>订单确认</em></div>
        <button className="button button--primary button--full button--large" onClick={() => finish(true)} disabled={!payment || processing}>{processing ? <><LoaderCircle className="spin" />支付中</> : "确认支付"}</button>
        <button className="text-button centered" onClick={() => finish(false)} disabled={processing}>取消并返回商户</button>
      </main>
    </div>
  );
}

export function PaymentResultPage() {
  const { paymentId } = useParams();
  const navigate = useNavigate();
  const [retrying, setRetrying] = useState(false);
  const [payment, setPayment] = useState<PaymentSession | null>(null);
  const [order, setOrder] = useState<Order | null>(null);
  const [error, setError] = useState("");
  useTitle("支付结果");

  useEffect(() => {
    if (!paymentId) return;
    api.getPayment(paymentId).then(async (next) => { setPayment(next); setOrder(await api.getOrder(next.orderId)); }).catch((cause) => setError(cause.message));
  }, [paymentId]);

  if (error) return <PaymentError message={error} onRetry={() => window.location.reload()} />;
  if (!payment || !order) return <PaymentLoading />;
  const success = payment.status === "succeeded";
  const errorMessages: Record<string, string> = {
    insufficient_funds: "账户余额不足",
    network_error: "支付网络暂时不可用",
    expired: "支付会话已过期",
  };

  async function retryPayment() {
    if (!order || !payment) return;
    setRetrying(true);
    setError("");
    try {
      const next = await api.createPayment(order.id, payment.method === "cod" ? "qr" : payment.method);
      
      navigate(payment.method === "redirect" ? "/payment/redirect/" + next.id : "/payment/" + next.id);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "无法重新发起支付");
      setRetrying(false);
    }
  }

  return (
    <div className="container payment-result">
      <div className={"result-hero " + (success ? "success" : "failure")}>
        {success ? <CheckCircle2 size={58} /> : <XCircle size={58} />}
        <span className="eyebrow">{success ? "PAYMENT COMPLETE" : "PAYMENT INTERRUPTED"}</span>
        <h1>{success ? "支付成功" : errorMessages[payment.outcome] ?? "支付未完成"}</h1>
        <p>{success ? "订单已进入处理流程，你可以查看订单详情或继续购物。" : "订单仍然保留，可以更换支付方式或重新尝试。"}</p>
        <strong>{money(payment.amount)}</strong>
      </div>
      <div className="result-order-card">
        <div><span>订单编号</span><strong>{order.id}</strong></div><div><span>支付方式</span><strong>{{ qr: "扫码支付", redirect: "跳转支付", "quick-card": "快捷卡支付", cod: "货到付款" }[payment.method]}</strong></div><div><span>订单状态</span><strong>{success ? "已支付" : "待支付"}</strong></div>
      </div>
      <div className="result-actions">
        <Link className="button button--primary" to={"/order/" + order.token}>{success ? "查看订单" : "返回订单"}</Link>{success ? <Link className="button button--ghost" to="/">继续购物</Link> : <button className="button button--ghost" onClick={retryPayment} disabled={retrying}>{retrying ? <><LoaderCircle className="spin" size={16} />正在发起支付</> : "重新支付"}</button>}
      </div>
    </div>
  );
}

export function OrderPage() {
  const { orderToken } = useParams();
  const { getProductById, getVariant } = useCatalog();
  const navigate = useNavigate();
  const [order, setOrder] = useState<Order | null>(null);
  const [error, setError] = useState("");
  const [acting, setActing] = useState(false);
  useTitle("订单详情");
  useEffect(() => { if (orderToken) api.getOrder(orderToken).then(setOrder).catch((cause) => setError(cause.message)); }, [orderToken]);
  if (error) return <PaymentError message={error} onRetry={() => window.location.reload()} />;
  if (!order) return <PaymentLoading />;
  const meta = getOrderStatusMeta(order.status);
  const StatusIcon = meta.icon;

  async function startPayment() {
    if (!order) return;
    setActing(true);
    try {
      const payment = await api.createPayment(order.id, "qr");
      
      navigate("/payment/" + payment.id);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "无法发起支付");
      setActing(false);
    }
  }

  async function confirmReceipt() {
    if (!order) return;
    setActing(true);
    try {
      const updated = await api.confirmReceipt(order.token);
      setOrder(updated);
      
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "确认收货失败");
    } finally {
      setActing(false);
    }
  }

  return (
    <div className="container order-page">
      <Breadcrumbs items={[{ label: "订单详情" }]} />
      <div className="order-status-card">
        <div className="order-status-icon"><StatusIcon /></div>
        <div><span className="eyebrow">ORDER STATUS</span><h1>{meta.label}</h1><p>{meta.description} · 订单 {order.id} · 创建于 {new Date(order.createdAt).toLocaleString("zh-CN")}</p></div>
        {order.status === "awaiting_payment" && <button className="button button--primary" onClick={startPayment} disabled={acting}>{acting ? <><LoaderCircle className="spin" size={16} />处理中</> : "继续支付"}</button>}
        {order.status === "shipped" && <button className="button button--primary" onClick={confirmReceipt} disabled={acting}>{acting ? <><LoaderCircle className="spin" size={16} />处理中</> : "确认收货"}</button>}
      </div>
      <div className="order-layout">
        <section><h2>商品清单</h2>{order.items.map((item) => { const product = getProductById(item.productId); if (!product) return null; const variant = getVariant(product, item.variantId); return <div className="order-item" key={item.id}><img src={product.images[0]} alt="" /><div><Link to={"/product/" + product.slug}>{product.title}</Link><small>{Object.values(variant.attributes).join(" · ")} · 数量 {item.quantity}</small></div><strong>{money(variant.price * item.quantity)}</strong></div>; })}</section>
        <aside><h2>配送与金额</h2><div><span>收货信息</span><strong>{order.checkout.address.recipient} · {order.checkout.address.phone}</strong><small>{order.checkout.address.province} {order.checkout.address.city} {order.checkout.address.district} {order.checkout.address.detail}</small></div><div><span>商品小计</span><strong>{money(order.quote.subtotal)}</strong></div><div><span>优惠</span><strong>-{money(order.quote.discount)}</strong></div><div><span>配送</span><strong>{order.quote.shipping ? money(order.quote.shipping) : "免费"}</strong></div><div className="summary-total"><span>订单总额</span><strong>{money(order.quote.total)}</strong></div></aside>
      </div>
      <div className="order-timeline"><span className="done"><i><Check /></i><strong>订单已创建</strong></span><em /><span className={meta.step >= 1 ? "done" : ""}><i>{meta.step >= 1 ? <Check /> : "2"}</i><strong>支付确认</strong></span><em /><span className={meta.step >= 2 ? "done" : ""}><i>{meta.step >= 2 ? <Check /> : "3"}</i><strong>商品配送</strong></span><em /><span className={meta.step >= 3 ? "done" : ""}><i>{meta.step >= 3 ? <Check /> : "4"}</i><strong>完成</strong></span></div>
    </div>
  );
}

function PaymentLoading() {
  return <div className="payment-loading"><LoaderCircle className="spin" size={38} /><h2>正在加载支付信息</h2><p>请稍候，不要重复提交。</p></div>;
}

function PaymentError({ message, onRetry }: { message: string; onRetry: () => void }) {
  return <div className="container empty-state page-404"><AlertCircle size={48} /><h1>暂时无法完成操作</h1><p>{message}</p><button className="button button--primary" onClick={onRetry}><RefreshCw size={17} />重新尝试</button></div>;
}

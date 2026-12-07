import { Route, Routes } from "react-router-dom";
import { PageShell } from "./components";
import { StoreProvider } from "./store/AppStore";
import { CatalogProvider } from "./store/CatalogStore";
import { CartPage, ComparePage, FavoritesPage, HomePage, NotFoundPage, ProductPage, SearchPage, ServicePage } from "./pages/commerce";
import { CheckoutPage, OrderPage, PaymentConfirmPage, PaymentPage, PaymentResultPage, RedirectPaymentPage } from "./pages/checkout";
import { OrdersPage } from "./pages/orders";

function StoreRoutes() {
  return (
    <PageShell>
      <Routes>
        <Route path="/" element={<HomePage />} />
        <Route path="/search" element={<SearchPage />} />
        <Route path="/product/:slug" element={<ProductPage />} />
        <Route path="/cart" element={<CartPage />} />
        <Route path="/checkout" element={<CheckoutPage />} />
        <Route path="/favorites" element={<FavoritesPage />} />
        <Route path="/compare" element={<ComparePage />} />
        <Route path="/orders" element={<OrdersPage />} />
        <Route path="/order/:orderToken" element={<OrderPage />} />
        <Route path="/service" element={<ServicePage />} />
        <Route path="*" element={<NotFoundPage />} />
      </Routes>
    </PageShell>
  );
}

/** 仅组合商城页面；任务页分流与采集生命周期由运行入口负责。 */
export function StorefrontApp() {
  return (
    <CatalogProvider>
      <StoreProvider>
        <Routes>
          <Route path="/payment/:paymentId" element={<PaymentPage />} />
          <Route path="/payment/confirm/:paymentId" element={<PaymentConfirmPage />} />
          <Route path="/payment/redirect/:paymentId" element={<RedirectPaymentPage />} />
          <Route path="/payment/result/:paymentId" element={<PaymentResultPage />} />
          <Route path="*" element={<StoreRoutes />} />
        </Routes>
      </StoreProvider>
    </CatalogProvider>
  );
}

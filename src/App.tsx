import { lazy, Suspense } from 'react'
import { Route, Routes } from 'react-router'
import { AdminRoutes } from './admin/routes.tsx'
import { ShopRoutes } from './shop/routes.tsx'

// dev/showcase route: lazy, so the shop bundle does not carry it
const Styleguide = lazy(() => import('./routes/styleguide.tsx'))

export default function App() {
  return (
    <Routes>
      <Route path="/admin/*" element={<AdminRoutes />} />
      <Route path="/styleguide" element={<Suspense><Styleguide /></Suspense>} />
      <Route path="*" element={<ShopRoutes />} />
    </Routes>
  )
}

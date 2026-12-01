import { Route, Routes } from 'react-router'
import { AdminRoutes } from './admin/routes.tsx'
import { ShopRoutes } from './shop/routes.tsx'

export default function App() {
  return (
    <Routes>
      <Route path="/admin/*" element={<AdminRoutes />} />
      <Route path="*" element={<ShopRoutes />} />
    </Routes>
  )
}

import { createBrowserRouter, RouterProvider } from 'react-router';
import { Toaster } from 'sonner';
import { useTheme } from '@/lib/theme/ThemeProvider';
import { routes } from './routes';

const router = createBrowserRouter(routes);

export function App() {
  const { resolved } = useTheme();
  return (
    <>
      <RouterProvider router={router} />
      <Toaster theme={resolved} position="bottom-right" richColors closeButton />
    </>
  );
}

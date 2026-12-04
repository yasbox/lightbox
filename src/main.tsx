import { createRoot } from 'react-dom/client';
import App from './App';
import './app.css';
import { setupPwa } from './pwa';

setupPwa();

// StrictMode は使わない（開発時に初期化が2回走ると、同じ canvas の WebGL を二重に作ってしまうため）
createRoot(document.getElementById('root')!).render(<App />);

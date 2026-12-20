import { createRoot } from 'react-dom/client';
import App from './App.jsx';
import AccessGate from './components/AccessGate.jsx';
import './styles.css';

// No <StrictMode>: in development it runs effects twice, and an effect here can spend a live AI request.
createRoot(document.getElementById('root')).render(<AccessGate><App /></AccessGate>);

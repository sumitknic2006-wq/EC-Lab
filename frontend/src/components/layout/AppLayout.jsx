import Header from './Header';
import Footer from './Footer';

/**
 * Shared layout foundation providing top navigation, responsive main container,
 * and academic institutional footer.
 */
export default function AppLayout({ children }) {
  return (
    <div className="app-layout-wrapper">
      <Header />
      <main className="app-layout-main">
        {children}
      </main>
      <Footer />
    </div>
  );
}

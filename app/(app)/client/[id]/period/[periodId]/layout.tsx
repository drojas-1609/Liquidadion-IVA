import { PositionProvider } from "./position";
export default function PeriodLayout({ children }: { children: React.ReactNode }) {
    return <PositionProvider>{children}</PositionProvider>;
}

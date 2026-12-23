import {Register} from "../cobranzas/register";
export const dynamic="force-dynamic";
export default async function Page({params,searchParams}:{params:Promise<{id:string}>;searchParams:Promise<Record<string,string|string[]|undefined>>}){
    return <Register id={(await params).id} sales={false} sp={await searchParams}/>;
}

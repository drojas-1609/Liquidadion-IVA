export function draftInput(data:FormData) {
    const text=(key:string)=>String(data.get(key)??"").trim();
    const recipient=text("recipient"), concept=text("concept"), amount=text("amount").replace(",",".");
    if (!recipient || recipient.length>120 || !concept || concept.length>400 ||
        !/^\d{1,16}(\.\d{1,2})?$/.test(amount) || !/[1-9]/.test(amount)) return null;
    return {recipient,concept,amount};
}

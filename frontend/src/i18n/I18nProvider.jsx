import { createContext,useContext,useEffect,useMemo,useState } from "react";
import { dictionaries,setActiveLanguage,translateIn } from "./translate.js";
import { languageLocale } from "./languages.js";
import { getPublicLanguageSettings } from "../api/app.js";
import { useAuth } from "../auth/AuthProvider.jsx";

const I18nContext=createContext(null);
export function I18nProvider({children}){
 const {accessToken,isAuthenticated,user}=useAuth();
 const [language,setLanguage]=useState("de");
 // Angemeldet: Sprache aus dem Profil (users.locale); sonst Standard des Admins
 const userLocale=isAuthenticated?user?.locale:null;
 useEffect(()=>{let active=true;(async()=>{
   if(userLocale){setLanguage(dictionaries[userLocale]?userLocale:"de");return;}
   try{
     const global=await getPublicLanguageSettings(accessToken);
     const selected=global?.defaultLanguage || "de";
     if(active)setLanguage(dictionaries[selected]?selected:"de");
   }catch{if(active)setLanguage("de");}
 })();return()=>{active=false};},[accessToken,userLocale]);
 useEffect(()=>{document.documentElement.lang=language;},[language]);
 setActiveLanguage(language);
 const locale=languageLocale(language);
 const value=useMemo(()=>({
   language,locale,setLanguage,
   t:(key,paramsOrFallback,fallback)=>translateIn(language,key,paramsOrFallback,fallback),
   number:(value,options)=>new Intl.NumberFormat(locale,options).format(value),
   date:(value,options)=>new Intl.DateTimeFormat(locale,options).format(value instanceof Date?value:new Date(value)),
 }),[language,locale]);
 return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
}
export function useI18n(){const value=useContext(I18nContext);if(!value)throw new Error("useI18n requires I18nProvider");return value;}

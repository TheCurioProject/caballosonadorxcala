'use client';

import React, { useState } from 'react';
import { motion } from 'framer-motion';
import { 
  ArrowRight, BedDouble, Waves, 
  Utensils, Wifi, Sun, MoonStar 
} from 'lucide-react';
import { useDictionary } from '@/i18n/DictionaryContext';
import Image from 'next/image';
import dynamic from 'next/dynamic';
import { useRouter, useParams } from 'next/navigation';
export type { ServiceItem } from './ServiceModal';

const ServiceModal = dynamic(() => import('./ServiceModal').then(mod => mod.ServiceModal), { ssr: false });
const RoomModal = dynamic(() => import('./RoomModal').then(mod => mod.RoomModal), { ssr: false });

const images = [
  '/imagenes/05_amenities/amenity_01_private_rooms.webp', // Card 1: Rooms
  '/imagenes/05_amenities/amenity_02_pool_lounge_new.webp', // Pool
  '/imagenes/05_amenities/amenity_05_guest_kitchen.webp', // Guest Kitchen
  '/imagenes/05_amenities/amenity_06_wifi.webp', // Wifi
  '/imagenes/05_amenities/amenity_07_sunset_tour.webp', // Sunset
  '/imagenes/05_amenities/amenity_09_rooftop_terrace.webp' // Rooftop
];

const icons = [
  BedDouble, Waves, 
  Utensils, Wifi, Sun, MoonStar
];

import { getImageUrl } from '@/lib/siteImages';

export const Services = ({ imageSrc, siteImages, amenities, lang, rooms = [] }: { imageSrc?: string, siteImages?: any, amenities?: any[], lang?: string, rooms?: any[] }) => {
  const dict = useDictionary();
  const router = useRouter();
  const params = useParams();
  const currentLang = lang || params?.lang || 'en';
  const [selectedService, setSelectedService] = useState<any | null>(null);
  // The rooms card opens the rooms themselves (same expanded cards as the rooms section).
  const [selectedRoom, setSelectedRoom] = useState<number | null>(null);

  // Build the full service items
  const serviceItems: any[] = (amenities && amenities.length > 0 ? amenities : (dict as any).services.items)
    .map((item: any, index: number) => {
      // Handle both old JSON format (title, short, desc) and new DB format (titleEs, titleEn, etc)
      const isDbItem = item.id && (item.titleEs || item.titleEn);
      return {
        id: `service-${index}`,
        title: isDbItem ? (currentLang === 'es' ? item.titleEs : item.titleEn) : item.title,
        short: isDbItem ? (currentLang === 'es' ? item.shortEs : item.shortEn) : item.short,
        desc: isDbItem ? (currentLang === 'es' ? item.descEs : item.descEn) : item.desc,
        image: siteImages ? getImageUrl(images[index % images.length], siteImages) : images[index % images.length],
        icon: icons[index % icons.length],
        // First card of the section: "6 private rooms".
        opensRooms: index === 0 && rooms.length > 0
      };
    });

  return (
    <>
      <section className="py-20 md:py-32 bg-[#23211F] text-[#F9F7F4] relative overflow-hidden border-t border-white/10">
        <div className="max-w-[1200px] mx-auto px-4 sm:px-6 md:px-12 lg:px-16 mb-12">
          <motion.div 
            initial={{ opacity: 0, y: 20 }}
            whileInView={{ opacity: 1, y: 0 }}
            viewport={{ once: true, margin: "-100px" }}
            transition={{ duration: 0.7 }}
          >
            <h2 className="text-[#9B7E67] uppercase tracking-[0.3em] text-sm md:text-base font-bold mb-3">
              {(dict as any).services.subtitle}
            </h2>
            <h3 className="font-serif text-4xl md:text-5xl lg:text-6xl leading-tight">
              {(dict as any).services.title}
            </h3>
          </motion.div>

          <div className="mt-12 md:mt-16 flex flex-col lg:flex-row gap-8 lg:gap-12 items-start">
            
            {/* Left side: Image */}
            <motion.div 
              initial={{ opacity: 0, x: -30 }}
              whileInView={{ opacity: 1, x: 0 }}
              viewport={{ once: true, margin: "-100px" }}
              transition={{ duration: 0.7 }}
              className="w-full lg:w-5/12 h-[300px] sm:h-[400px] lg:h-[550px] relative rounded-[2rem] overflow-hidden shadow-2xl flex-shrink-0 lg:sticky lg:top-32"
            >
              <Image 
                src={imageSrc || images[0]}
                alt="6 Habitaciones Privadas"
                fill
                sizes="(max-width: 1024px) 100vw, 40vw"
                className="object-cover"
              />
              <div className="absolute inset-0 bg-gradient-to-tr from-black/20 to-transparent"></div>
            </motion.div>

            {/* Right side: List of amenities */}
            <div className="w-full lg:w-7/12 flex flex-col gap-3 sm:gap-4">
              {serviceItems.map((service, index) => {
                const Icon = service.icon;
                
                return (
                  <motion.div
                    key={service.id}
                    initial={{ opacity: 0, y: 20 }}
                    whileInView={{ opacity: 1, y: 0 }}
                    viewport={{ once: true, margin: "-50px" }}
                    transition={{ duration: 0.5, delay: index * 0.1 }}
                  >
                    <button
                      onClick={() => {
                        if (service.opensRooms) setSelectedRoom(0);
                        else setSelectedService(service);
                      }}
                      aria-haspopup="dialog"
                      className="group w-full text-left flex items-start sm:items-center gap-4 sm:gap-6 p-4 sm:p-5 rounded-2xl bg-white/[0.03] hover:bg-[#9B7E67]/20 border border-white/10 hover:border-[#9B7E67]/50 transition-all duration-300 relative overflow-hidden active:scale-[0.98]"
                    >
                      {/* Icon container */}
                      <div className="flex-shrink-0 w-12 h-12 sm:w-14 sm:h-14 rounded-full bg-[#1A1816] border border-white/10 flex items-center justify-center text-[#9B7E67] group-hover:bg-[#9B7E67] group-hover:text-white group-hover:border-[#9B7E67] transition-all duration-300 shadow-sm">
                        <Icon size={24} strokeWidth={1.5} />
                      </div>
                      
                      {/* Content */}
                      <div className="flex-1 min-w-0">
                        <h4 className="font-serif text-xl md:text-2xl sm:text-xl md:text-2xl text-[#F9F7F4] group-hover:text-[#9B7E67] transition-colors duration-300 mb-1">
                          {service.title}
                        </h4>
                        <p className="text-[#F9F7F4]/70 text-sm md:text-base sm:text-sm md:text-base line-clamp-2 group-hover:text-[#F9F7F4]/90 transition-colors duration-300 leading-relaxed">
                          {service.short}
                        </p>
                        <span className="mt-2.5 inline-block text-xs sm:text-sm uppercase tracking-widest font-bold text-[#C9AE96] group-hover:text-white underline decoration-[#9B7E67]/60 underline-offset-4 transition-colors duration-300">
                          {(dict as any).services.moreDetails}
                        </span>
                      </div>

                      {/* Arrow button (the whole card is the clickable control) */}
                      <span aria-hidden="true" className="flex-shrink-0 self-center w-10 h-10 sm:w-12 sm:h-12 rounded-full border border-white/20 flex items-center justify-center text-[#F9F7F4]/80 group-hover:bg-[#9B7E67] group-hover:border-[#9B7E67] group-hover:text-white transition-all duration-300">
                        <ArrowRight size={20} strokeWidth={1.75} className="transition-transform duration-300 group-hover:translate-x-0.5" />
                      </span>
                    </button>
                  </motion.div>
                );
              })}
            </div>

          </div>
        </div>
      </section>

      {/* Modal */}
      <ServiceModal service={selectedService} onClose={() => setSelectedService(null)} />
      {rooms.length > 0 && (
        <RoomModal rooms={rooms} index={selectedRoom} onIndexChange={setSelectedRoom} onClose={() => setSelectedRoom(null)} />
      )}
    </>
  );
};
